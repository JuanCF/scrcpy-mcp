import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { FinishedRecording } from "../src/utils/screen-record.js"

const { execAdb } = vi.hoisted(() => ({ execAdb: vi.fn() }))
vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  execAdb,
  resolveSerial: async (serial?: string) => serial ?? "FAKE",
}))

const { AdbError } = await import("../src/utils/adb.js")
const { finishedRecordings, recordingGenerations } = await import("../src/utils/screen-record.js")
const { registerAppTools } = await import("../src/tools/apps.js")
const { registerFileTools } = await import("../src/tools/files.js")
const { registerVisionTools } = await import("../src/tools/vision.js")

type Handler = (args: Record<string, unknown>) => Promise<{
  content: Array<{ text: string }>
  isError?: boolean
}>
const handlers = new Map<string, Handler>()
const server = {
  registerTool: (name: string, _config: unknown, fn: Handler) => { handlers.set(name, fn) },
} as never
registerAppTools(server)
registerFileTools(server)
registerVisionTools(server)

const TEN_MINUTES = 600000
let tmpDir: string
let apkPath: string

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "scrcpy-mcp-transfer-"))
  apkPath = path.join(tmpDir, "app.apk")
  fs.writeFileSync(apkPath, "not a real apk")
})
afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
beforeEach(() => {
  execAdb.mockReset()
  recordingGenerations.set("FAKE", 1)
  finishedRecordings.set("FAKE", {
    remotePath: "/sdcard/rec.mp4",
    exit: { code: 0, signal: null },
    output: "",
    generation: 1,
  } as FinishedRecording)
})

const timeOut = () => new AdbError("ADB command failed: adb\ntimed out after 600 s", {
  stdout: "", stderr: "", timedOut: true, exitCode: null,
})

const transfers: Array<[string, string, () => Record<string, unknown>]> = [
  ["file_push", "push", () => ({ localPath: apkPath, remotePath: "/sdcard/a" })],
  ["file_pull", "pull", () => ({ remotePath: "/sdcard/a", localPath: path.join(tmpDir, "a") })],
  ["app_install", "install", () => ({ apkPath })],
  ["screen_record_stop", "pull", () => ({ pullToHost: true, localPath: path.join(tmpDir, "r.mp4") })],
]

describe.each(transfers)("%s", (tool, adbCommand, args) => {
  it("may take up to 10 minutes", async () => {
    execAdb.mockResolvedValue({ stdout: "Success", stderr: "" })
    const result = await handlers.get(tool)!(args())
    expect(result.isError).toBeFalsy()
    expect(execAdb).toHaveBeenCalledExactlyOnceWith(
      expect.arrayContaining(["-s", "FAKE", adbCommand]), TEN_MINUTES
    )
  })

  it("says that it timed out, and after how long", async () => {
    execAdb.mockRejectedValue(timeOut())
    const result = await handlers.get(tool)!(args())
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain("timed out after 600 s")
  })
})

describe("screen_record_stop after a pull that timed out", () => {
  it("can pull the recording again", async () => {
    const stop = handlers.get("screen_record_stop")!
    const args = { pullToHost: true, localPath: path.join(tmpDir, "r.mp4") }
    execAdb.mockRejectedValueOnce(timeOut())
    const failed = await stop(args)
    expect(failed.content[0].text).toContain("Call screen_record_stop again to retry the pull")

    execAdb.mockResolvedValueOnce({ stdout: "", stderr: "" })
    const retried = await stop(args)
    expect(retried.isError).toBeFalsy()
    expect(retried.content[0].text).toContain("saved to")
  })
})
