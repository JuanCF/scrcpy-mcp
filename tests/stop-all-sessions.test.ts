import { describe, it, expect, vi, beforeAll, afterAll } from "vitest"
import * as fs from "fs"
import * as os from "os"
import * as path from "path"

const resolveSerial = vi.hoisted(() => vi.fn<(serial?: string) => Promise<string>>())

vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  resolveSerial,
}))

const { startSession, stopAllSessions } = await import("../src/utils/scrcpy.js")

describe("stopAllSessions", () => {
  let dir: string
  const savedServerPath = process.env.SCRCPY_SERVER_PATH

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "scrcpy-mcp-stop-all-"))
    const serverPath = path.join(dir, "scrcpy-server")
    fs.writeFileSync(serverPath, "")
    process.env.SCRCPY_SERVER_PATH = serverPath
  })

  afterAll(() => {
    if (savedServerPath === undefined) delete process.env.SCRCPY_SERVER_PATH
    else process.env.SCRCPY_SERVER_PATH = savedServerPath
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it("waits for a session start that is still under way", async () => {
    let fail!: (err: Error) => void
    resolveSerial.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))

    const start = startSession("pending-device")
    start.catch(() => {})
    let stopped = false
    const stopping = stopAllSessions().then(() => { stopped = true })

    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(stopped).toBe(false)

    fail(new Error("device gone"))
    await stopping
    expect(stopped).toBe(true)
    await expect(start).rejects.toThrow("device gone")
  })

  it("returns at once when nothing is running or starting", async () => {
    await expect(stopAllSessions()).resolves.toBeUndefined()
  })

  it("refuses a session start once it has begun", async () => {
    await stopAllSessions()
    resolveSerial.mockClear()

    await expect(startSession("late-device")).rejects.toThrow("shutting down")
    expect(resolveSerial).not.toHaveBeenCalled()
  })
})
