import { EventEmitter } from "events"
import { constants } from "os"
import { PassThrough } from "stream"
import { execFileSync, type ChildProcess } from "child_process"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  execAdbShell: vi.fn<(serial: string, command: string, timeout?: number) => Promise<string>>(),
  resolveSerial: vi.fn<(serial?: string) => Promise<string>>(),
  spawn: vi.fn(),
}))

vi.mock("child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("child_process")>(),
  spawn: mocks.spawn,
}))
vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  execAdbShell: mocks.execAdbShell,
  resolveSerial: mocks.resolveSerial,
}))

interface ToolResult {
  content: Array<{ text: string }>
  isError?: boolean
  structuredContent?: { success?: boolean; message?: string }
}

type Handler = (args: Record<string, unknown>) => Promise<ToolResult>
type ScreenRecordModule = typeof import("../src/utils/screen-record.js") & {
  stopAllScreenRecordings?: () => Promise<void>
}

class FakeProcess extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  kill = vi.fn()

  asChildProcess(): ChildProcess {
    return this as unknown as ChildProcess
  }

  close(): void {
    this.emit("close", 0, null)
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function loadTools() {
  const screenRecord = await import("../src/utils/screen-record.js") as ScreenRecordModule
  const { registerVisionTools } = await import("../src/tools/vision.js")
  const handlers = new Map<string, Handler>()
  registerVisionTools({
    registerTool: (name: string, _config: unknown, handler: Handler) => {
      handlers.set(name, handler)
    },
  } as never)
  const stopAll = screenRecord.stopAllScreenRecordings
  expect(stopAll, "screen-record.ts exports its shutdown stop").toBeTypeOf("function")
  return {
    recordingSessions: screenRecord.recordingSessions,
    start: handlers.get("screen_record_start")!,
    stop: handlers.get("screen_record_stop")!,
    stopAll: stopAll!,
  }
}

function track(recordingSessions: Map<string, { proc: ChildProcess; remotePath: string; generation: number }>,
  serial: string, remotePath: string): FakeProcess {
  const proc = new FakeProcess()
  recordingSessions.set(serial, { proc: proc.asChildProcess(), remotePath, generation: 1 })
  return proc
}

async function onPlatform(platform: string, run: () => Promise<void>): Promise<void> {
  const original = Object.getOwnPropertyDescriptor(process, "platform")!
  Object.defineProperty(process, "platform", { ...original, value: platform })
  try {
    await run()
  } finally {
    Object.defineProperty(process, "platform", original)
  }
}

describe("screen recording shutdown", () => {
  beforeEach(() => {
    vi.resetModules()
    mocks.execAdbShell.mockReset()
    mocks.resolveSerial.mockReset()
    mocks.spawn.mockReset()
  })

  it("signals every active recording and waits for local adb to close without killing it", async () => {
    const { recordingSessions, stopAll } = await loadTools()
    const first = track(recordingSessions, "FIRST", "/sdcard/first.mp4")
    const second = track(recordingSessions, "SECOND", "/sdcard/second.mp4")
    mocks.execAdbShell.mockResolvedValue("signalled")

    let settled = false
    const stopping = stopAll()
    stopping.then(() => { settled = true }, () => { settled = true })
    await vi.waitFor(() => expect(mocks.execAdbShell).toHaveBeenCalledTimes(2))

    expect(mocks.execAdbShell.mock.calls.map(([serial]) => serial).sort()).toEqual(["FIRST", "SECOND"])
    for (const [, command] of mocks.execAdbShell.mock.calls) {
      expect(command).toContain("pgrep -f")
      expect(command).toContain("kill -INT")
    }
    await sleep(100)
    expect(settled).toBe(false)
    expect(first.kill).not.toHaveBeenCalled()
    expect(second.kill).not.toHaveBeenCalled()

    first.close()
    await sleep(50)
    expect(settled).toBe(false)
    second.close()
    await expect(stopping).resolves.toBeUndefined()
    expect(first.kill).not.toHaveBeenCalled()
    expect(second.kill).not.toHaveBeenCalled()
  })

  it("repeats only when no process was found, and never signals a found process twice", async () => {
    const { recordingSessions, stopAll } = await loadTools()
    const proc = track(recordingSessions, "RETRY", "/sdcard/retry.mp4")
    mocks.execAdbShell
      .mockResolvedValueOnce("not-found")
      .mockResolvedValueOnce("signalled")

    let settled = false
    const stopping = stopAll()
    stopping.then(() => { settled = true }, () => { settled = true })
    await vi.waitFor(() => expect(mocks.execAdbShell).toHaveBeenCalledTimes(2))
    await sleep(400)

    expect(mocks.execAdbShell).toHaveBeenCalledTimes(2)
    expect(settled).toBe(false)
    expect(proc.kill).not.toHaveBeenCalled()
    proc.close()
    await expect(stopping).resolves.toBeUndefined()
  })

  it("does not repeat a lookup after local adb closes without finding a process", async () => {
    const { recordingSessions, stopAll } = await loadTools()
    const proc = track(recordingSessions, "CLOSED", "/sdcard/closed.mp4")
    mocks.execAdbShell.mockResolvedValue("not-found")

    const stopping = stopAll()
    await vi.waitFor(() => expect(mocks.execAdbShell).toHaveBeenCalledTimes(1))
    proc.close()
    await expect(stopping).resolves.toBeUndefined()
    await sleep(250)
    expect(mocks.execAdbShell).toHaveBeenCalledTimes(1)
    expect(proc.kill).not.toHaveBeenCalled()
  })

  it("repeats a signal command that failed, until one succeeds", async () => {
    const { recordingSessions, stopAll } = await loadTools()
    const proc = track(recordingSessions, "FLAKY", "/sdcard/flaky.mp4")
    mocks.execAdbShell
      .mockRejectedValueOnce(new Error("protocol fault"))
      .mockResolvedValue("signalled")
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})

    try {
      const stopping = stopAll()
      await vi.waitFor(() => expect(mocks.execAdbShell).toHaveBeenCalledTimes(2))
      await sleep(250)
      expect(mocks.execAdbShell).toHaveBeenCalledTimes(2)
      proc.close()
      await expect(stopping).resolves.toBeUndefined()
    } finally {
      errors.mockRestore()
    }
  })

  it("waits for a screen_record_stop in progress, without a signal of its own", async () => {
    const { recordingSessions, stop, stopAll } = await loadTools()
    const proc = track(recordingSessions, "STOPPING", "/sdcard/stopping.mp4")
    mocks.resolveSerial.mockResolvedValue("STOPPING")
    let finishSignal!: (output: string) => void
    mocks.execAdbShell
      .mockReturnValueOnce(new Promise((resolve) => { finishSignal = resolve }))
      .mockResolvedValue("done")

    const manualStop = stop({ serial: "STOPPING" })
    await vi.waitFor(() => expect(mocks.execAdbShell).toHaveBeenCalledTimes(1))
    let settled = false
    const stopping = stopAll().then(() => { settled = true })
    await sleep(50)
    expect(settled).toBe(false)
    expect(mocks.execAdbShell).toHaveBeenCalledTimes(1)

    finishSignal("")
    await vi.waitFor(() => expect(proc.kill).toHaveBeenCalled())
    proc.close()
    await stopping
    expect((await manualStop).structuredContent?.success).toBe(true)
  })

  it("tells from the last digit of SigCgt whether SIGINT is still caught", async () => {
    const { SIGINT_CAUGHT_DIGITS } = await import("../src/utils/screen-record.js")
    const caught = new RegExp(`SigCgt.*[${SIGINT_CAUGHT_DIGITS}]$`)
    const sigintBit = 1 << (constants.signals.SIGINT - 1)
    for (const digit of "0123456789abcdef") {
      expect(caught.test(`SigCgt:\t0000004c400084f${digit}`), digit)
        .toBe((parseInt(digit, 16) & sigintBit) !== 0)
    }
  })

  // Runs the command that is sent to the device in a local shell, with the
  // commands that look at and signal a process replaced.
  it.skipIf(process.platform === "win32").each([
    ["still catches SIGINT", "echo 'SigCgt: 0000004c400084fb'", ["kill -INT 42", "signalled"]],
    ["is stopping already", "echo 'SigCgt: 0000004c400084f8'", ["not-found"]],
    ["has no SigCgt in its status", "echo 'State: R (running)'", ["not-found"]],
    ["has a status that cannot be read", "return 2", ["not-found"]],
  ])("signals only a screenrecord known to catch SIGINT: one that %s", async (_case, status, output) => {
    const { recordingSessions, stopAll } = await loadTools()
    const proc = track(recordingSessions, "SHELL", "/sdcard/shell.mp4")
    mocks.execAdbShell.mockResolvedValue("signalled")
    const stopping = stopAll()
    const command = mocks.execAdbShell.mock.calls[0][1]
    proc.close()
    await stopping

    const script = `pgrep() { echo 42; }; kill() { echo "kill $*"; }; status_file() { ${status}; }; ` +
      `grep() { text=$(status_file) || return 2; printf '%s\\n' "$text" | command grep "$1" "$2"; }; ${command}`
    expect(execFileSync("sh", ["-c", script], { encoding: "utf8" }).trim().split("\n")).toEqual(output)
  })

  it("takes over a screen_record_stop whose adb command the shutdown cut off", async () => {
    const { recordingSessions, stop, stopAll } = await loadTools()
    const proc = track(recordingSessions, "CUT_OFF", "/sdcard/cut-off.mp4")
    mocks.resolveSerial.mockResolvedValue("CUT_OFF")
    let failStop!: (error: Error) => void
    mocks.execAdbShell
      .mockReturnValueOnce(new Promise((_resolve, reject) => { failStop = reject }))
      .mockResolvedValue("signalled")
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})

    try {
      const manualStop = stop({ serial: "CUT_OFF" })
      await vi.waitFor(() => expect(mocks.execAdbShell).toHaveBeenCalledTimes(1))
      const stopping = stopAll()
      failStop(new Error("killed by SIGINT"))
      await vi.waitFor(() => expect(mocks.execAdbShell).toHaveBeenCalledTimes(2))
      expect(mocks.execAdbShell.mock.calls[1][1]).toContain("SigCgt")
      expect(proc.kill).not.toHaveBeenCalled()
      proc.close()
      await expect(stopping).resolves.toBeUndefined()
      await manualStop
      expect(proc.kill).not.toHaveBeenCalled()
    } finally {
      errors.mockRestore()
    }
  })

  it("does not reject when the adb signal command fails", async () => {
    const { recordingSessions, stopAll } = await loadTools()
    const proc = track(recordingSessions, "GONE", "/sdcard/gone.mp4")
    mocks.execAdbShell.mockRejectedValue(new Error("device offline"))
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})

    try {
      const stopping = stopAll()
      await vi.waitFor(() => expect(mocks.execAdbShell).toHaveBeenCalledTimes(1))
      proc.close()
      await expect(stopping).resolves.toBeUndefined()
      expect(proc.kill).not.toHaveBeenCalled()
    } finally {
      errors.mockRestore()
    }
  })

  it.each([
    ["linux", true],
    ["darwin", true],
    ["win32", false],
  ])("on %s, starts the recording's adb out of reach of Ctrl+C (detached: %s)", async (platform, detached) => {
    const { start } = await loadTools()
    const proc = new FakeProcess()
    mocks.resolveSerial.mockResolvedValue("GROUP")
    mocks.spawn.mockReturnValue(proc.asChildProcess())

    await onPlatform(platform, async () => {
      const starting = start({ serial: "GROUP", remotePath: "/sdcard/group.mp4" })
      await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(1))
      proc.emit("spawn")
      await starting
      proc.close()
    })
    expect(mocks.spawn.mock.calls[0][2]).toMatchObject({ detached, windowsHide: true })
  })

  it("returns an error and starts no process after shutdown began", async () => {
    const { start, stopAll } = await loadTools()
    mocks.resolveSerial.mockResolvedValue("LATE")
    await stopAll()

    const result = await start({ serial: "LATE", remotePath: "/sdcard/late.mp4" })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain("shutting down")
    expect(mocks.spawn).not.toHaveBeenCalled()
  })

  it("refuses a start whose device resolution finishes after shutdown began", async () => {
    const { start, stopAll } = await loadTools()
    let resolveDevice!: (serial: string) => void
    mocks.resolveSerial.mockReturnValue(new Promise((resolve) => { resolveDevice = resolve }))

    const starting = start({ serial: "PENDING", remotePath: "/sdcard/pending.mp4" })
    await vi.waitFor(() => expect(mocks.resolveSerial).toHaveBeenCalledTimes(1))
    await stopAll()
    resolveDevice("PENDING")
    const result = await starting

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain("shutting down")
    expect(mocks.spawn).not.toHaveBeenCalled()
  })
})
