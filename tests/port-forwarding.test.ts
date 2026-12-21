import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest"
import { EventEmitter } from "events"
import { PassThrough } from "stream"
import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import type { ChildProcess } from "child_process"
import type { ScrcpySession } from "../src/utils/scrcpy.js"

const mocks = vi.hoisted(() => ({
  execAdb: vi.fn(),
  execAdbShell: vi.fn(),
  resolveSerial: vi.fn(),
  spawn: vi.fn(),
}))

vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  execAdb: mocks.execAdb,
  execAdbShell: mocks.execAdbShell,
  resolveSerial: mocks.resolveSerial,
}))

vi.mock("child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("child_process")>(),
  spawn: mocks.spawn,
}))

const {
  closeSession,
  setupPortForwarding,
  startSession,
} = await import("../src/utils/scrcpy.js")

const SERIAL = "test-device"
const SCID = 0x1234
const PORT = 32123

function forwardedPort(args: string[]): number | null {
  const match = args.join(" ").match(/forward --remove tcp:(\d+)$/)
  return match ? Number(match[1]) : null
}

describe("per-session port forwarding", () => {
  let dir: string
  const savedServerPath = process.env.SCRCPY_SERVER_PATH
  const savedServerVersion = process.env.SCRCPY_SERVER_VERSION
  const savedLauncher = process.env.SCRCPY_MCP_LAUNCHER

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "scrcpy-mcp-forward-"))
    const serverPath = path.join(dir, "scrcpy-server")
    fs.writeFileSync(serverPath, "")
    process.env.SCRCPY_SERVER_PATH = serverPath
    process.env.SCRCPY_SERVER_VERSION = "3.3.4"
    process.env.SCRCPY_MCP_LAUNCHER = "0"
  })

  beforeEach(() => {
    mocks.execAdb.mockReset()
    mocks.execAdbShell.mockReset()
    mocks.resolveSerial.mockReset()
    mocks.spawn.mockReset()
    mocks.execAdb.mockImplementation(async (args: string[]) => {
      if (args[2] === "forward" && args[3] === "tcp:0") {
        return { stdout: `${PORT}\n`, stderr: "" }
      }
      return { stdout: "", stderr: "" }
    })
    mocks.execAdbShell.mockResolvedValue("")
    mocks.resolveSerial.mockImplementation(async (serial?: string) => serial ?? SERIAL)
  })

  afterAll(() => {
    if (savedServerPath === undefined) delete process.env.SCRCPY_SERVER_PATH
    else process.env.SCRCPY_SERVER_PATH = savedServerPath
    if (savedServerVersion === undefined) delete process.env.SCRCPY_SERVER_VERSION
    else process.env.SCRCPY_SERVER_VERSION = savedServerVersion
    if (savedLauncher === undefined) delete process.env.SCRCPY_MCP_LAUNCHER
    else process.env.SCRCPY_MCP_LAUNCHER = savedLauncher
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it("asks adb for a free port and returns the one it prints", async () => {
    await expect(setupPortForwarding(SERIAL, SCID)).resolves.toBe(PORT)
    expect(mocks.execAdb).toHaveBeenCalledWith([
      "-s", SERIAL, "forward", "tcp:0", "localabstract:scrcpy_00001234",
    ])
  })

  it("rejects output that does not contain a port", async () => {
    mocks.execAdb.mockResolvedValueOnce({ stdout: "", stderr: "" })
    await expect(setupPortForwarding(SERIAL, SCID)).rejects.toThrow(/port/i)
  })

  it("clears and removes only the session's own port when closed twice", async () => {
    const session = {
      serial: SERIAL,
      scid: SCID,
      port: PORT,
    } as unknown as ScrcpySession

    const first = closeSession(SERIAL, session)
    const second = closeSession(SERIAL, session)
    await Promise.all([first, second])

    const removals = mocks.execAdb.mock.calls
      .map(([args]) => forwardedPort(args))
      .filter((port) => port !== null)
    expect(removals).toEqual([PORT])
    expect(session.port).toBeNull()
  })

  it("removes the assigned port when starting the server fails", async () => {
    const child = new EventEmitter() as ChildProcess
    Object.assign(child, {
      stderr: new PassThrough(),
      unref: vi.fn(),
      kill: vi.fn(),
    })
    mocks.spawn.mockImplementation(() => {
      queueMicrotask(() => child.emit("error", new Error("spawn failed")))
      return child
    })

    await expect(startSession(SERIAL)).rejects.toThrow("spawn failed")

    expect(mocks.execAdb).toHaveBeenCalledWith([
      "-s", SERIAL, "forward", "tcp:0", expect.stringMatching(/^localabstract:scrcpy_/),
    ])
    expect(mocks.execAdb).toHaveBeenCalledWith([
      "-s", SERIAL, "forward", "--remove", `tcp:${PORT}`,
    ])
  })
})
