import { EventEmitter } from "events"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ChildProcess } from "child_process"
import type { ScrcpySession } from "../src/utils/scrcpy.js"

const mocks = vi.hoisted(() => ({
  execAdbRaw: vi.fn(),
  resolveSerial: vi.fn(),
  getSession: vi.fn(),
  getLatestFrame: vi.fn(),
  waitForScreenToSettle: vi.fn(),
  spawn: vi.fn(),
}))

vi.mock("child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("child_process")>(),
  spawn: mocks.spawn,
}))
vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  execAdbRaw: mocks.execAdbRaw,
  resolveSerial: mocks.resolveSerial,
}))
vi.mock("../src/utils/scrcpy.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/scrcpy.js")>(),
  getSession: mocks.getSession,
  getLatestFrame: mocks.getLatestFrame,
  waitForScreenToSettle: mocks.waitForScreenToSettle,
}))
vi.mock("../src/utils/ffmpeg.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/ffmpeg.js")>(),
  findFfmpeg: () => "/mock/ffmpeg",
}))

const { screenrecordPattern } = await import("../src/utils/screen-record.js")
const {
  DEFAULT_SCREENSHOT_MAX_SIZE,
  fitWithinFilter,
  registerVisionTools,
} = await import("../src/tools/vision.js")

// screen_record_stop finds screenrecord on the device with `pgrep -f` and
// this pattern, then stops it with SIGINT. toybox matches it as an extended regex against the
// process's command line, which JavaScript's RegExp reads the same way.
const matches = (remotePath: string, cmdline: string): boolean =>
  new RegExp(screenrecordPattern(remotePath)).test(cmdline)

describe("screenrecordPattern", () => {
  it("matches the screenrecord process recording to the path", () => {
    expect(matches("/sdcard/screen_record.mp4", "screenrecord /sdcard/screen_record.mp4")).toBe(true)
  })

  it("matches it with a time limit and with a full binary path", () => {
    expect(matches("/sdcard/a.mp4", "screenrecord --time-limit 30 /sdcard/a.mp4")).toBe(true)
    expect(matches("/sdcard/a.mp4", "/system/bin/screenrecord /sdcard/a.mp4")).toBe(true)
  })

  it("does not match a recording to another path", () => {
    expect(matches("/sdcard/a.mp4", "screenrecord /sdcard/b.mp4")).toBe(false)
    expect(matches("/sdcard/a.mp4", "screenrecord /sdcard/a.mp4.bak")).toBe(false)
  })

  it("does not match the shell that runs pgrep with the pattern", () => {
    const pattern = screenrecordPattern("/sdcard/a.mp4")
    expect(matches("/sdcard/a.mp4", `/system/bin/sh -c p=$(pgrep -f '${pattern}')`)).toBe(false)
  })

  it("treats regex characters in the path literally", () => {
    expect(matches("/sdcard/a.mp4", "screenrecord /sdcard/aXmp4")).toBe(false)
    expect(matches("/sdcard/clip (1).mp4", "screenrecord /sdcard/clip (1).mp4")).toBe(true)
  })
})

describe("fitWithinFilter", () => {
  it("bounds the long side, keeps the aspect ratio with an even short side, and never enlarges", () => {
    expect(fitWithinFilter(640)).toBe(
      "scale='if(gte(iw,ih),min(iw,640),-2)':'if(gte(iw,ih),-2,min(ih,640))'"
    )
  })

  it("scales ADB screenshots to a session's default frame size", () => {
    expect(DEFAULT_SCREENSHOT_MAX_SIZE).toBe(1024)
  })
})

interface ScreenshotResult {
  content: Array<{ type: string; data: string; mimeType: string }>
  structuredContent: { mimeType: string; encoding: string; source: string }
}

type ScreenshotHandler = (args: {
  maxSize?: number
  serial?: string
}) => Promise<ScreenshotResult>

const handlers = new Map<string, ScreenshotHandler>()
registerVisionTools({
  registerTool: (name: string, _config: unknown, handler: ScreenshotHandler) => {
    handlers.set(name, handler)
  },
} as never)
const screenshot = handlers.get("screenshot")!

function conversionProcess(output?: Buffer) {
  const proc = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter
    stderr: EventEmitter
    stdin: { on: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> }
    kill: ReturnType<typeof vi.fn>
  }
  proc.stdout = new EventEmitter()
  proc.stderr = new EventEmitter()
  proc.stdin = {
    on: vi.fn(),
    end: vi.fn(() => {
      queueMicrotask(() => {
        if (output) proc.stdout.emit("data", output)
        else proc.stderr.emit("data", Buffer.from("conversion failed"))
        proc.emit("close", output ? 0 : 1)
      })
    }),
  }
  proc.kill = vi.fn()
  return proc
}

function videoSession(): ScrcpySession {
  return { controlSocket: { destroyed: false } } as unknown as ScrcpySession
}

function expectImage(
  result: ScreenshotResult,
  data: Buffer,
  mimeType: string,
  source: string
): void {
  expect(result.content).toEqual([{
    type: "image",
    data: data.toString("base64"),
    mimeType,
  }])
  expect(result.structuredContent).toEqual({ mimeType, encoding: "base64", source })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, "error").mockImplementation(() => {})
  mocks.resolveSerial.mockImplementation(async (serial?: string) => serial ?? "test-serial")
  mocks.getSession.mockReturnValue(undefined)
  mocks.getLatestFrame.mockReturnValue(null)
  mocks.waitForScreenToSettle.mockResolvedValue(0)
})

describe("screenshot", () => {
  it("converts an ADB screenshot to JPEG at the default size", async () => {
    const png = Buffer.from("raw png")
    const jpeg = Buffer.from("converted jpeg")
    const conversion = conversionProcess(jpeg)
    mocks.execAdbRaw.mockResolvedValue(png)
    mocks.spawn.mockReturnValue(conversion as unknown as ChildProcess)

    const result = await screenshot({})

    expectImage(result, jpeg, "image/jpeg", "adb")
    expect(mocks.execAdbRaw).toHaveBeenCalledWith([
      "-s", "test-serial", "exec-out", "screencap", "-p",
    ])
    expect(mocks.spawn.mock.calls[0][1]).toEqual(expect.arrayContaining([
      "-vf", fitWithinFilter(DEFAULT_SCREENSHOT_MAX_SIZE),
    ]))
    expect(conversion.stdin.end).toHaveBeenCalledWith(png)
  })

  it("returns the session frame unchanged when maxSize is omitted", async () => {
    const frame = Buffer.from("session jpeg")
    mocks.getSession.mockReturnValue(videoSession())
    mocks.getLatestFrame.mockReturnValue(frame)

    const result = await screenshot({ serial: "phone" })

    expectImage(result, frame, "image/jpeg", "scrcpy")
    expect(mocks.waitForScreenToSettle).toHaveBeenCalledWith("phone")
    expect(mocks.spawn).not.toHaveBeenCalled()
    expect(mocks.execAdbRaw).not.toHaveBeenCalled()
  })

  it("returns the full session frame when requested conversion fails", async () => {
    const frame = Buffer.from("session jpeg")
    mocks.getSession.mockReturnValue(videoSession())
    mocks.getLatestFrame.mockReturnValue(frame)
    mocks.spawn.mockReturnValue(conversionProcess() as unknown as ChildProcess)

    const result = await screenshot({ maxSize: 640 })

    expectImage(result, frame, "image/jpeg", "scrcpy")
    expect(mocks.execAdbRaw).not.toHaveBeenCalled()
  })

  it("returns the original PNG when ADB conversion fails", async () => {
    const png = Buffer.from("raw png")
    mocks.execAdbRaw.mockResolvedValue(png)
    mocks.spawn.mockReturnValue(conversionProcess() as unknown as ChildProcess)

    const result = await screenshot({})

    expectImage(result, png, "image/png", "adb")
  })
})
