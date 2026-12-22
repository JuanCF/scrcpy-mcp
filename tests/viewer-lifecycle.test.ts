import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { EventEmitter } from "events"
import { PassThrough } from "stream"
import type { ChildProcess } from "child_process"
import * as net from "net"
import { z } from "zod"
import type { FrameSize } from "../src/utils/h264.js"
import type { ScrcpySession } from "../src/utils/scrcpy.js"

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  execFile: vi.fn(),
  execAdb: vi.fn(),
  execAdbShell: vi.fn(),
  earlyExit: vi.fn(),
  frameSizeListener: {
    current: null as null | ((serial: string, size: FrameSize) => void),
  },
}))

vi.mock("child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("child_process")>(),
  spawn: mocks.spawn,
  execFile: mocks.execFile,
}))

vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  execAdb: mocks.execAdb,
  execAdbShell: mocks.execAdbShell,
}))

vi.mock("../src/utils/process.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/process.js")>(),
  earlyExit: mocks.earlyExit,
}))

vi.mock("../src/utils/scrcpy.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/scrcpy.js")>(),
  onFrameSizeChange: (listener: (serial: string, size: FrameSize) => void) => {
    mocks.frameSizeListener.current = listener
    return () => {
      if (mocks.frameSizeListener.current === listener) mocks.frameSizeListener.current = null
    }
  },
}))

const {
  __deleteSessionForTests,
  __storeSessionForTests,
  closeSession,
  getSession,
} = await import("../src/utils/scrcpy.js")
const {
  getMjpegPort,
  isMjpegServerRunning,
  startMjpegServer,
  startStreamViewer,
  stopMjpegServer,
} = await import("../src/utils/mjpeg.js")
const { registerVideoTools } = await import("../src/tools/video.js")

interface ToolResult {
  content: Array<{ text: string }>
  structuredContent?: Record<string, unknown>
  isError?: boolean
}
type ToolHandler = (args: Record<string, unknown>) => Promise<ToolResult>

let startHandler!: ToolHandler
let startShape!: z.ZodRawShape
registerVideoTools({
  registerTool: (
    name: string,
    config: { inputSchema: z.ZodRawShape },
    handler: ToolHandler
  ) => {
    if (name !== "start_video_stream") return
    startShape = config.inputSchema
    startHandler = handler
  },
} as never)

const SERIAL = "viewer-device"
const viewers: ChildProcess[] = []
let nextPid = 1000
let nextScid = 1
let session: ScrcpySession

function fakeViewer(): ChildProcess {
  const viewer = new EventEmitter() as ChildProcess
  Object.assign(viewer, {
    pid: nextPid++,
    killed: false,
    stderr: new PassThrough(),
    kill: vi.fn(() => {
      viewer.killed = true
      queueMicrotask(() => viewer.emit("exit", null, "SIGTERM"))
      return true
    }),
  })
  viewers.push(viewer)
  queueMicrotask(() => viewer.emit("spawn"))
  return viewer
}

function runningDecoder(): ChildProcess {
  const decoder = new EventEmitter() as ChildProcess
  Object.assign(decoder, {
    stdin: null,
    exitCode: null,
    signalCode: null,
    kill: vi.fn(() => true),
  })
  return decoder
}

function makeSession(): ScrcpySession {
  const controlSocket = { destroyed: false, destroy: vi.fn() }
  return {
    serial: SERIAL,
    scid: nextScid++,
    port: null,
    controlSocket,
    videoSocket: null,
    audioSocket: null,
    videoProcess: null,
    frameBuffer: null,
    options: {},
  } as unknown as ScrcpySession
}

async function openStream(): Promise<ChildProcess> {
  const url = await startMjpegServer(SERIAL, 0)
  const result = await startStreamViewer(SERIAL, url)
  expect(result).toEqual({ opened: true })
  return viewers[viewers.length - 1]
}

async function callStartVideo(): Promise<ToolResult> {
  const probe = net.createServer()
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve))
  const port = (probe.address() as net.AddressInfo).port
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  const args = z.object(startShape).parse({ serial: SERIAL, port })
  return startHandler(args)
}

function message(result: ToolResult): string {
  return JSON.parse(result.content[0].text).message as string
}

describe("viewer ownership across sessions", () => {
  const savedDisplay = process.env.DISPLAY

  beforeEach(() => {
    process.env.DISPLAY = ":0"
    viewers.length = 0
    session = makeSession()
    __storeSessionForTests(session)
    mocks.spawn.mockReset()
    mocks.spawn.mockImplementation(fakeViewer)
    mocks.execFile.mockReset()
    mocks.execFile.mockImplementation((...args: unknown[]) => {
      const callback = args.find((arg) => typeof arg === "function") as
        (error: Error, stdout: string) => void
      queueMicrotask(() => callback(new Error("X11 inspection unavailable"), ""))
      return new EventEmitter()
    })
    mocks.execAdb.mockReset()
    mocks.execAdb.mockResolvedValue({ stdout: "", stderr: "" })
    mocks.execAdbShell.mockReset()
    mocks.execAdbShell.mockResolvedValue("")
    mocks.earlyExit.mockReset()
    mocks.earlyExit.mockResolvedValue(null)
  })

  afterEach(async () => {
    stopMjpegServer(SERIAL)
    const stored = getSession(SERIAL)
    if (stored) await closeSession(SERIAL, stored)
    for (const viewer of viewers) {
      if (!viewer.killed) viewer.kill()
    }
    if (savedDisplay === undefined) delete process.env.DISPLAY
    else process.env.DISPLAY = savedDisplay
  })

  it("closes the earlier viewer when the stream starts again", async () => {
    const first = await openStream()
    const second = await openStream()

    expect(first.killed).toBe(true)
    expect(second.killed).toBe(false)
    expect(viewers).toHaveLength(2)
  })

  it("closes the earlier viewer even when its session was replaced", async () => {
    const first = await openStream()
    session = makeSession()
    __storeSessionForTests(session)

    const second = await openStream()
    expect(first.killed).toBe(true)
    expect(second.killed).toBe(false)
  })

  it("stopping the stream closes its viewer without a session", async () => {
    const viewer = await openStream()
    __deleteSessionForTests(SERIAL)

    expect(stopMjpegServer(SERIAL)).toBe(true)
    expect(viewer.killed).toBe(true)
    expect(isMjpegServerRunning(SERIAL)).toBe(false)
  })

  it("closing a session leaves the stream viewer open", async () => {
    const viewer = await openStream()

    await closeSession(SERIAL, session)
    expect(viewer.killed).toBe(false)
    expect(isMjpegServerRunning(SERIAL)).toBe(true)
  })

  it.each([
    {
      name: "no video",
      videoAvailable: false,
      reason: /no video/i,
      action: /screenshot/,
    },
    {
      name: "decoder not running",
      videoAvailable: true,
      reason: /ffmpeg/,
      action: /stop_session/,
    },
  ])("returns an error for $name without replacing an open stream", async (testCase) => {
    session.videoAvailable = testCase.videoAvailable
    session.videoProcess = null
    const viewer = await openStream()
    const port = getMjpegPort(SERIAL)

    const result = await callStartVideo()

    expect(result.isError).toBe(true)
    expect(message(result)).toMatch(testCase.reason)
    expect(message(result)).toMatch(testCase.action)
    expect(isMjpegServerRunning(SERIAL)).toBe(true)
    expect(getMjpegPort(SERIAL)).toBe(port)
    expect(viewer.killed).toBe(false)
    expect(viewers).toHaveLength(1)
  })

  it("starts with a running decoder even when no frame has arrived", async () => {
    session.videoAvailable = true
    session.videoProcess = runningDecoder()
    session.frameBuffer = null

    const result = await callStartVideo()

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent?.status).toBe("started")
    expect(isMjpegServerRunning(SERIAL)).toBe(true)
    expect(viewers).toHaveLength(1)
  })

  it("a rotation still closes and reopens the viewer", async () => {
    const first = await openStream()

    mocks.frameSizeListener.current?.(SERIAL, { width: 1600, height: 720 })
    await vi.waitFor(() => expect(viewers).toHaveLength(2))
    await vi.waitFor(() => expect(mocks.earlyExit).toHaveBeenCalledTimes(2))

    expect(first.killed).toBe(true)
    expect(viewers[1].killed).toBe(false)
  })
})
