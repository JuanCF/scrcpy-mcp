import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { FinishedRecording } from "../src/utils/screen-record.js"

const { execAdb } = vi.hoisted(() => ({ execAdb: vi.fn() }))
vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  execAdb,
  resolveSerial: async (serial?: string) => serial ?? "FAKE",
}))

const { finishedRecordings } = await import("../src/utils/screen-record.js")
const { registerVisionTools } = await import("../src/tools/vision.js")

type Handler = (args: Record<string, unknown>) => Promise<{
  content: Array<{ text: string }>
  isError?: boolean
  structuredContent?: { success: boolean; localPath?: string }
}>
const handlers = new Map<string, Handler>()
registerVisionTools({
  registerTool: (name: string, _config: unknown, fn: Handler) => { handlers.set(name, fn) },
} as never)

const VIDEO = "not a real video"
let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "scrcpy-mcp-recording-name-"))
  // Stands in for `adb pull`: writes the file where adb was told to, with a
  // relative path taken from tmpDir instead of the working directory.
  execAdb.mockReset()
  execAdb.mockImplementation(async (args: string[]) => {
    fs.writeFileSync(path.resolve(tmpDir, args[args.length - 1]), VIDEO)
    return { stdout: "", stderr: "" }
  })
})
afterEach(() => {
  finishedRecordings.clear()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

async function pullRecording(serial: string, localPath?: string) {
  finishedRecordings.set(serial, {
    remotePath: "/sdcard/rec.mp4",
    exit: { code: 0, signal: null },
    output: "",
  } as FinishedRecording)
  return handlers.get("screen_record_stop")!({ serial, pullToHost: true, localPath })
}

// The folder is listed, rather than the reported path read: on NTFS a name with
// a colon writes to a hidden stream of another file, and reading it back works.
function filesWritten(): Array<{ name: string; size: number }> {
  return fs.readdirSync(tmpDir)
    .map((name) => ({ name, size: fs.statSync(path.join(tmpDir, name)).size }))
}

describe("the file screen_record_stop pulls to", () => {
  it.each([
    ["Wi-Fi", "192.168.1.5:5555", "recording-192.168.1.5_5555.mp4"],
    ["IPv6", "[fe80::1]:5555", "recording-_fe80__1__5555.mp4"],
    ["USB", "R5CT1234ABC", "recording-R5CT1234ABC.mp4"],
  ])("is named after the serial of a %s device", async (_kind, serial, name) => {
    const result = await pullRecording(serial)
    expect(result.isError, result.content[0].text).toBeFalsy()
    expect(filesWritten()).toEqual([{ name, size: VIDEO.length }])
    expect(result.structuredContent?.localPath).toBe(`./${name}`)
  })

  it("is the localPath given by the caller, unchanged", async () => {
    const localPath = path.join(tmpDir, "my take (1).mp4")
    const result = await pullRecording("192.168.1.5:5555", localPath)
    expect(result.isError, result.content[0].text).toBeFalsy()
    expect(filesWritten()).toEqual([{ name: "my take (1).mp4", size: VIDEO.length }])
    expect(result.structuredContent?.localPath).toBe(localPath)
  })
})
