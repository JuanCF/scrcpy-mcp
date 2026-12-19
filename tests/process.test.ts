import { describe, it, expect, vi, beforeAll, afterAll } from "vitest"
import { spawn } from "child_process"
import { PassThrough } from "stream"
import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import { describeExit, earlyExit, outputTail } from "../src/utils/process.js"
import { hasViewerDisplay } from "../src/utils/mjpeg.js"

const node = process.execPath

describe("earlyExit", () => {
  it("returns how a process exited within the grace period", async () => {
    const proc = spawn(node, ["-e", "process.exit(3)"])
    expect(await earlyExit(proc, 5000)).toEqual({ code: 3, signal: null })
  })

  it("returns null for a process still running after it", async () => {
    const proc = spawn(node, ["-e", "setTimeout(() => {}, 5000)"])
    expect(await earlyExit(proc, 200)).toBeNull()
    proc.kill()
  })

  it("answers at once for a process that already exited", async () => {
    const proc = spawn(node, ["-e", ""])
    await new Promise((resolve) => proc.once("exit", resolve))
    expect(await earlyExit(proc, 5000)).toEqual({ code: 0, signal: null })
  })
})

describe("outputTail", () => {
  it("keeps the last bytes written to stdout and stderr", async () => {
    const proc = spawn(node, ["-e", "process.stdout.write('a'.repeat(100)); process.stderr.write('the end')"])
    const tail = outputTail([proc.stdout, proc.stderr], 20)
    await new Promise((resolve) => proc.once("close", resolve))
    expect(tail().length).toBeLessThanOrEqual(20)
    expect(tail()).toContain("the end")
  })
})

describe("outputTail decoding", () => {
  it("keeps a character split across chunks of one stream while another writes", () => {
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const tail = outputTail([stdout, stderr])
    // "é" is C3 A9 in UTF-8; stdout writes between its two bytes.
    stderr.write(Buffer.from([0xc3]))
    stdout.write("O")
    stderr.write(Buffer.from([0xa9]))
    expect(tail()).toBe("Oé")
  })

  it("keeps only the last characters", () => {
    const stream = new PassThrough()
    const tail = outputTail([stream], 5)
    stream.write("0123456789")
    expect(tail()).toBe("56789")
  })
})

describe("describeExit", () => {
  it("names the exit code or the signal", () => {
    expect(describeExit({ code: 1, signal: null })).toBe("exit code 1")
    expect(describeExit({ code: null, signal: "SIGKILL" })).toBe("signal SIGKILL")
  })
})

describe("hasViewerDisplay", () => {
  it("needs an X11 or Wayland session on Linux, or an explicit SDL driver", () => {
    expect(hasViewerDisplay({}, "linux")).toBe(false)
    expect(hasViewerDisplay({ DISPLAY: ":0" }, "linux")).toBe(true)
    expect(hasViewerDisplay({ WAYLAND_DISPLAY: "wayland-0" }, "linux")).toBe(true)
    expect(hasViewerDisplay({ SDL_VIDEODRIVER: "kmsdrm" }, "linux")).toBe(true)
  })

  it("assumes a display on macOS and Windows", () => {
    expect(hasViewerDisplay({}, "darwin")).toBe(true)
    expect(hasViewerDisplay({}, "win32")).toBe(true)
  })
})

describe.skipIf(process.platform === "win32")("screen_record_start", () => {
  const originalAdb = process.env.ADB_PATH
  let tmpDir: string
  type Handler = (args: Record<string, unknown>) => Promise<{
    content: Array<{ text: string }>
    isError?: boolean
    structuredContent?: { success: boolean }
  }>
  let handler: Handler
  let stopHandler: Handler

  // screenrecord's answer depends on the path, like the real one: a missing
  // directory fails at once, anything else records until killed.
  // `adb pull` writes the target, so a pulled recording can be checked.
  // screen_record_stop's device-side stop (pgrep, kill -INT) succeeds, and
  // its check then finds screenrecord gone.
  const fakeAdb = [
    "#!/bin/sh",
    'if [ "$3" = pull ]; then case "$5" in *slow-fail*) sleep 3; exit 1;; esac; echo recording > "$5" || exit 1; exit 0; fi',
    'if [ "$3" = shell ]; then case "$4" in',
    '  *"pgrep -f"*"/pgrep-error/"*) pgrep() { return 2; }; eval "$4"; exit $?;;',
    '  *"pgrep -f"*"/poll-error/"*"echo running"*) pgrep() { return 2; }; eval "$4"; exit $?;;',
    '  *"pgrep -f"*"/poll-error/"*) pgrep() { return 1; }; eval "$4"; exit $?;;',
    '  *"pgrep -f"*"/slow-stop/"*"echo running"*) echo done; exit 0;;',
    '  *"pgrep -f"*"/slow-stop/"*) sleep 1; exit 0;;',
    '  *"pgrep -f"*"/stop-error/"*) exit 1;;',
    '  *"pgrep -f"*"echo running"*) echo done; exit 0;;',
    '  *"pgrep -f"*) exit 0;;',
    'esac; fi',
    'for last; do :; done',
    'eval "set -- $last"; last="$1"',
    'case "$last" in',
    '  /sdcard/my) echo "remote path split into $# arguments" >&2; exit 1;;',
    '  /missing/*) echo "Unable to open \'$last\': No such file or directory" >&2; exit 1;;',
    '  /limit/*) sleep 1.5; exit 0;;',
    '  /dies/*) sleep 1.5; echo "Encoder error" >&2; exit 1;;',
    '  *) exec sleep 30;;',
    "esac",
  ].join("\n")

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "scrcpy-mcp-adb-"))
    const adb = path.join(tmpDir, "adb")
    fs.writeFileSync(adb, `${fakeAdb}\n`, { mode: 0o755 })
    // ADB_PATH is read when constants.ts loads, so load the tools afresh.
    process.env.ADB_PATH = adb
    vi.resetModules()
    const { registerVisionTools } = await import("../src/tools/vision.js")
    const handlers = new Map<string, Handler>()
    registerVisionTools({
      registerTool: (name: string, _config: unknown, fn: Handler) => {
        handlers.set(name, fn)
      },
    } as never)
    handler = handlers.get("screen_record_start")!
    stopHandler = handlers.get("screen_record_stop")!
  })

  afterAll(() => {
    if (originalAdb === undefined) delete process.env.ADB_PATH
    else process.env.ADB_PATH = originalAdb
    fs.rmSync(tmpDir, { recursive: true, force: true })
    vi.resetModules()
  })

  it("reports screenrecord failing at startup, with what it said", async () => {
    const result = await handler({ serial: "FAKE", remotePath: "/missing/rec.mp4" })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain("screenrecord failed on device FAKE (exit code 1)")
    expect(result.content[0].text).toContain("Unable to open")
  })

  it("reports a recording that keeps running as started", async () => {
    const result = await handler({ serial: "FAKE2", remotePath: "/sdcard/rec.mp4" })
    expect(result.isError).toBeUndefined()
    expect(result.structuredContent?.success).toBe(true)
    expect(result.content[0].text).toContain("Recording started on device FAKE2")

    const stopped = await stopHandler({ serial: "FAKE2" })
    expect(stopped.content[0].text).toContain("Recording stopped")
  })

  it("passes a remotePath containing spaces to screenrecord as one shell argument", async () => {
    const result = await handler({ serial: "FAKE2B", remotePath: "/sdcard/my demo.mp4" })
    expect(result.isError).toBeUndefined()
    expect(result.structuredContent?.success).toBe(true)
    expect(result.content[0].text).toContain("Recording started on device FAKE2B")

    const stopped = await stopHandler({ serial: "FAKE2B" })
    expect(stopped.content[0].text).toContain("Recording stopped")
  })

  it("refuses a second start while the first is still starting", async () => {
    const first = handler({ serial: "FAKE3", remotePath: "/sdcard/a.mp4" })
    const second = await handler({ serial: "FAKE3", remotePath: "/sdcard/b.mp4" })
    expect(second.structuredContent?.success).toBe(false)
    expect(second.content[0].text).toContain("already in progress")

    expect((await first).structuredContent?.success).toBe(true)
    await stopHandler({ serial: "FAKE3" })
  })

  it("lets screen_record_stop stop a recording that is still starting", async () => {
    const start = handler({ serial: "FAKE4", remotePath: "/sdcard/c.mp4" })
    // Within the startup wait: before the fix, stop found nothing to stop.
    await new Promise((resolve) => setTimeout(resolve, 100))
    const stopped = await stopHandler({ serial: "FAKE4" })
    expect(stopped.content[0].text).toContain("Recording stopped")

    const started = await start
    expect(started.structuredContent?.success).toBe(false)
    expect(started.content[0].text).toContain("stopped by screen_record_stop while it was starting")
  })

  // Past the 1 s startup wait, so the recording is reported as started, and
  // then past its end.
  const outlast = () => new Promise((resolve) => setTimeout(resolve, 2000))

  it("lets screen_record_stop collect a recording that hit its time limit", async () => {
    const started = await handler({ serial: "FAKE5", remotePath: "/limit/rec.mp4" })
    expect(started.content[0].text).toContain("Recording started")
    await outlast()

    const localPath = path.join(tmpDir, "pulled.mp4")
    const stopped = await stopHandler({ serial: "FAKE5", pullToHost: true, localPath })
    expect(stopped.structuredContent?.success).toBe(true)
    expect(stopped.content[0].text).toContain("had already ended on its own (time limit reached)")
    expect(stopped.content[0].text).toContain(`saved to ${localPath}`)
    expect(fs.existsSync(localPath)).toBe(true)

    // Collected once: there is nothing left to stop.
    const again = await stopHandler({ serial: "FAKE5" })
    expect(again.content[0].text).toContain("No recording in progress")
  })

  it("reports a recording that ended on its own with an error", async () => {
    await handler({ serial: "FAKE6", remotePath: "/dies/rec.mp4" })
    await outlast()

    const stopped = await stopHandler({ serial: "FAKE6" })
    expect(stopped.content[0].text).toContain("ended on its own with an error (exit code 1): Encoder error")
    expect(stopped.content[0].text).toContain("File saved on device at /dies/rec.mp4")
  })

  it("forgets an uncollected recording when a new one starts", async () => {
    await handler({ serial: "FAKE7", remotePath: "/limit/old.mp4" })
    await outlast()
    await handler({ serial: "FAKE7", remotePath: "/sdcard/new.mp4" })

    const stopped = await stopHandler({ serial: "FAKE7" })
    expect(stopped.content[0].text).toContain("Recording stopped. File saved on device at /sdcard/new.mp4")

    // The old recording was discarded, so it cannot surface now either.
    const again = await stopHandler({ serial: "FAKE7" })
    expect(again.structuredContent?.success).toBe(false)
    expect(again.content[0].text).toContain("No recording in progress")
  })

  it("never offers a failed start for collection, whichever of close and the start runs first", async () => {
    for (let attempt = 0; attempt < 10; attempt++) {
      const failed = await handler({ serial: "FAKE8", remotePath: "/missing/rec.mp4" })
      expect(failed.isError).toBe(true)
      // Let close run if it has not yet.
      await new Promise((resolve) => setTimeout(resolve, 50))
      const stopped = await stopHandler({ serial: "FAKE8" })
      expect(stopped.content[0].text).toContain("No recording in progress")
    }
  })

  it("keeps a recording whose pull failed, so the pull can be retried", async () => {
    await handler({ serial: "FAKE9", remotePath: "/limit/rec.mp4" })
    await outlast()

    const unwritable = path.join(tmpDir, "no-such-dir", "rec.mp4")
    const failed = await stopHandler({ serial: "FAKE9", pullToHost: true, localPath: unwritable })
    expect(failed.isError).toBe(true)
    expect(failed.content[0].text).toContain("Call screen_record_stop again to retry the pull")

    const localPath = path.join(tmpDir, "retried.mp4")
    const retried = await stopHandler({ serial: "FAKE9", pullToHost: true, localPath })
    expect(retried.structuredContent?.success).toBe(true)
    expect(retried.content[0].text).toContain("had already ended on its own (time limit reached)")
    expect(fs.existsSync(localPath)).toBe(true)
  })

  it("does not bring back a recording superseded while its pull was failing", async () => {
    // A ends on its own; its pull is slow and will fail.
    await handler({ serial: "FAKE11", remotePath: "/limit/a.mp4" })
    await outlast()
    const pullA = stopHandler({
      serial: "FAKE11", pullToHost: true, localPath: path.join(tmpDir, "slow-fail.mp4"),
    })

    // Meanwhile B starts, is stopped and collected: both maps are empty again.
    await new Promise((resolve) => setTimeout(resolve, 100))
    await handler({ serial: "FAKE11", remotePath: "/sdcard/b.mp4" })
    const stoppedB = await stopHandler({ serial: "FAKE11" })
    expect(stoppedB.content[0].text).toContain("File saved on device at /sdcard/b.mp4")

    const failedA = await pullA
    expect(failedA.isError).toBe(true)
    expect(failedA.content[0].text).not.toContain("retry the pull")

    const again = await stopHandler({ serial: "FAKE11" })
    expect(again.content[0].text).toContain("No recording in progress")
  })

  it("keeps a recording stopped by hand whose pull failed", async () => {
    await handler({ serial: "FAKE10", remotePath: "/sdcard/rec.mp4" })
    const unwritable = path.join(tmpDir, "no-such-dir", "rec.mp4")
    const failed = await stopHandler({ serial: "FAKE10", pullToHost: true, localPath: unwritable })
    expect(failed.content[0].text).toContain("Recording stopped, but pulling it")

    const localPath = path.join(tmpDir, "retried-stop.mp4")
    const retried = await stopHandler({ serial: "FAKE10", pullToHost: true, localPath })
    expect(retried.structuredContent?.success).toBe(true)
    expect(retried.content[0].text).toContain(`Recording stopped; saved to ${localPath}`)
  })

  it("refuses a new recording until the previous device-side stop finishes", async () => {
    await handler({ serial: "FAKE12", remotePath: "/slow-stop/rec.mp4" })
    const stopping = stopHandler({ serial: "FAKE12" })
    await new Promise((resolve) => setTimeout(resolve, 100))

    const refused = await handler({ serial: "FAKE12", remotePath: "/slow-stop/rec.mp4" })
    expect(refused.structuredContent?.success).toBe(false)
    expect(refused.content[0].text).toContain("still stopping")
    expect((await stopping).structuredContent?.success).toBe(true)

    const started = await handler({ serial: "FAKE12", remotePath: "/sdcard/restarted.mp4" })
    expect(started.structuredContent?.success).toBe(true)
    await stopHandler({ serial: "FAKE12" })
  })

  it("preserves the completion warning when a failed pull is retried", async () => {
    await handler({ serial: "FAKE13", remotePath: "/stop-error/rec.mp4" })
    const unwritable = path.join(tmpDir, "no-such-dir", "unfinished.mp4")
    const failed = await stopHandler({ serial: "FAKE13", pullToHost: true, localPath: unwritable })
    expect(failed.isError).toBe(true)
    expect(failed.content[0].text).toContain("could not confirm that screenrecord finished writing")
    expect(failed.content[0].text).toContain("may not play")
    expect(failed.content[0].text).not.toContain("within 10 s")

    const localPath = path.join(tmpDir, "retried-unfinished.mp4")
    const retried = await stopHandler({ serial: "FAKE13", pullToHost: true, localPath })
    expect(retried.structuredContent?.success).toBe(true)
    expect(retried.content[0].text).toContain("may not play")
    expect(retried.content[0].text).toContain(`saved to ${localPath}`)
  })

  it("warns when the device process lookup or status poll fails", async () => {
    for (const [serial, remotePath] of [
      ["FAKE14", "/pgrep-error/rec.mp4"],
      ["FAKE15", "/poll-error/rec.mp4"],
    ]) {
      await handler({ serial, remotePath })
      const stopped = await stopHandler({ serial })
      expect(stopped.structuredContent?.success).toBe(true)
      expect(stopped.content[0].text).toContain("could not confirm that screenrecord finished writing")
      expect(stopped.content[0].text).toContain("may not play")
    }
  })
})
