import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from "vitest"
import { EventEmitter } from "events"
import { PassThrough } from "stream"
import { z } from "zod"
import type { ChildProcess } from "child_process"
import * as fs from "fs"
import * as net from "net"
import * as os from "os"
import * as path from "path"
import type { ScrcpySession, ScrcpySessionOptions } from "../src/utils/scrcpy.js"

const mocks = vi.hoisted(() => ({
  execAdb: vi.fn(),
  execAdbShell: vi.fn(),
  resolveSerial: vi.fn(),
  spawn: vi.fn(),
  execFile: vi.fn(),
  earlyExit: vi.fn(),
  probeBinary: vi.fn(),
  createRecordingSink: vi.fn(),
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
  execFile: mocks.execFile,
}))

vi.mock("../src/utils/process.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/process.js")>(),
  earlyExit: mocks.earlyExit,
}))

vi.mock("../src/utils/ffmpeg.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/ffmpeg.js")>(),
  probeBinary: mocks.probeBinary,
}))

vi.mock("../src/utils/audio.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/audio.js")>(),
  createRecordingSink: mocks.createRecordingSink,
}))

const {
  __setSessionLaunchForTests,
  __storeSessionForTests,
  closeSession,
  getSession,
  startSession,
} = await import("../src/utils/scrcpy.js")
const {
  attachAudioSink,
  releaseAudioSink,
  startAudioHub,
  stopAudioHub,
} = await import("../src/utils/audio.js")
const {
  getMjpegPort,
  isMjpegServerRunning,
  startMjpegServer,
  startStreamViewer,
  stopMjpegServer,
} = await import("../src/utils/mjpeg.js")
const {
  finaliseRecording,
  recordingSinks,
  registerAudioTools,
} = await import("../src/tools/audio.js")

const SERIAL = "audio-session-device"
const viewers: ChildProcess[] = []
let nextScid = 1
let nextPid = 2000

interface ToolResult {
  content: Array<{ text: string }>
  structuredContent?: Record<string, unknown>
  isError?: boolean
}
type ToolHandler = (args: Record<string, unknown>) => Promise<ToolResult>

const tools = new Map<string, { shape: z.ZodRawShape; handler: ToolHandler }>()
registerAudioTools({
  registerTool: (
    name: string,
    config: { inputSchema: z.ZodRawShape },
    handler: ToolHandler
  ) => {
    tools.set(name, { shape: config.inputSchema, handler })
  },
} as never)

async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const tool = tools.get(name)!
  const parsed = z.object(tool.shape).parse(args) as Record<string, unknown>
  return tool.handler(parsed)
}

function message(result: ToolResult): string {
  return JSON.parse(result.content[0].text).message as string
}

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

function startHub(): void {
  const socket = new EventEmitter() as unknown as net.Socket
  socket.resume = vi.fn()
  startAudioHub(SERIAL, socket)
}

function makeSession(
  options: ScrcpySessionOptions,
  audioAvailable = options.audio ?? false
): ScrcpySession {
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
    screenSize: { width: 720, height: 1600 },
    frameSize: { width: 720, height: 1600 },
    videoAvailable: true,
    audioAvailable,
    audioCodec: audioAvailable ? "raw" : null,
    clipboardContent: null,
    options,
  } as unknown as ScrcpySession
}

function storeActive(
  options: ScrcpySessionOptions,
  audioAvailable = options.audio ?? false
): ScrcpySession {
  const session = makeSession(options, audioAvailable)
  __storeSessionForTests(session)
  if (audioAvailable) startHub()
  return session
}

async function startRecording(): Promise<ToolResult> {
  return callTool("audio_record_start", {
    serial: SERIAL,
    localPath: path.join(dir, "recording.wav"),
    maxDuration: 1,
  })
}

let dir: string

describe("audio session restarts", () => {
  const launch = vi.fn<(serial: string, options: ScrcpySessionOptions) => Promise<ScrcpySession>>()
  const savedServerPath = process.env.SCRCPY_SERVER_PATH
  const savedDisplay = process.env.DISPLAY

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "scrcpy-mcp-audio-session-"))
    const serverPath = path.join(dir, "scrcpy-server")
    fs.writeFileSync(serverPath, "")
    process.env.SCRCPY_SERVER_PATH = serverPath
    process.env.DISPLAY = ":0"
  })

  beforeEach(() => {
    viewers.length = 0
    launch.mockReset()
    launch.mockImplementation(async (_serial, options) => {
      const session = makeSession(options)
      __storeSessionForTests(session)
      if (session.audioAvailable) startHub()
      return session
    })
    __setSessionLaunchForTests(launch)
    mocks.execAdb.mockReset()
    mocks.execAdb.mockResolvedValue({ stdout: "", stderr: "" })
    mocks.execAdbShell.mockReset()
    mocks.execAdbShell.mockResolvedValue("")
    mocks.resolveSerial.mockReset()
    mocks.resolveSerial.mockImplementation(async (serial?: string) => serial ?? SERIAL)
    mocks.spawn.mockReset()
    mocks.spawn.mockImplementation(fakeViewer)
    mocks.execFile.mockReset()
    mocks.execFile.mockImplementation((...args: unknown[]) => {
      const callback = args.find((arg) => typeof arg === "function") as
        (error: Error, stdout: string) => void
      queueMicrotask(() => callback(new Error("X11 inspection unavailable"), ""))
      return new EventEmitter()
    })
    mocks.earlyExit.mockReset()
    mocks.earlyExit.mockResolvedValue(null)
    mocks.probeBinary.mockReset()
    mocks.probeBinary.mockImplementation((name: string) => `/fake/${name}`)
    mocks.createRecordingSink.mockReset()
    mocks.createRecordingSink.mockImplementation((_serial, outputPath, format) => ({
      id: "recording",
      outputPath,
      format,
      write: vi.fn(),
      end: vi.fn(),
      ready: Promise.resolve(),
      closed: Promise.resolve(),
      killed: false,
      pcmBytes: 0,
      failure: null,
    }))
  })

  afterEach(async () => {
    __setSessionLaunchForTests(null)
    for (const [serial, recording] of recordingSinks) {
      finaliseRecording(serial, "user", recording)
    }
    recordingSinks.clear()
    for (const kind of ["recording", "playback", "clip"] as const) {
      releaseAudioSink(SERIAL, kind)
    }
    stopMjpegServer(SERIAL)
    stopAudioHub(SERIAL)
    const session = getSession(SERIAL)
    if (session) await closeSession(SERIAL, session)
    for (const viewer of viewers) {
      if (!viewer.killed) viewer.kill()
    }
  })

  afterAll(() => {
    if (savedServerPath === undefined) delete process.env.SCRCPY_SERVER_PATH
    else process.env.SCRCPY_SERVER_PATH = savedServerPath
    if (savedDisplay === undefined) delete process.env.DISPLAY
    else process.env.DISPLAY = savedDisplay
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it("keeps the other options, the same stream and its viewer when enabling audio", async () => {
    const existing = storeActive({ maxSize: 720, stayAwake: true, audio: false })
    const url = await startMjpegServer(SERIAL, 0)
    expect((await startStreamViewer(SERIAL, url)).opened).toBe(true)
    const viewer = viewers[0]

    const result = await startRecording()
    const current = getSession(SERIAL)
    expect(result.isError).not.toBe(true)
    expect(result.structuredContent?.sessionRestarted).toBe(true)
    expect(current).not.toBe(existing)
    expect(current?.options).toMatchObject({ maxSize: 720, stayAwake: true, audio: true })
    expect(isMjpegServerRunning(SERIAL)).toBe(true)
    expect(getMjpegPort(SERIAL)).toBe(0)
    expect(viewer.killed).toBe(false)
    expect(viewers).toHaveLength(1)
  })

  it("restarts a session whose audio was not available", async () => {
    const existing = storeActive({ maxSize: 720, audio: true }, false)

    const result = await startRecording()
    const current = getSession(SERIAL)
    expect(result.isError).not.toBe(true)
    expect(result.structuredContent?.sessionRestarted).toBe(true)
    expect(current).not.toBe(existing)
    expect(current?.audioAvailable).toBe(true)
    expect(launch).toHaveBeenCalledTimes(1)
  })

  it("passes the dropped session's options to its audio replacement", async () => {
    const existing = storeActive({
      maxSize: 640,
      maxFps: 15,
      stayAwake: true,
      screenOffTimeout: 600,
      audio: false,
    })
    existing.controlSocket = null

    const result = await startRecording()
    const current = getSession(SERIAL)
    expect(result.isError).not.toBe(true)
    expect(current).not.toBe(existing)
    expect(current?.options).toMatchObject({
      maxSize: 640,
      maxFps: 15,
      stayAwake: true,
      screenOffTimeout: 600,
      audio: true,
    })
  })

  it("keeps the options of a restart queued ahead of it", async () => {
    storeActive({ maxSize: 720, stayAwake: false, audio: false })
    // Hold the old session's teardown so the recording reads it while the
    // queued restart is still under way.
    let releaseKill!: () => void
    const killGate = new Promise<void>((resolve) => { releaseKill = resolve })
    mocks.execAdbShell.mockImplementationOnce(async () => {
      await killGate
      return ""
    })

    const restart = startSession(SERIAL, { stayAwake: true })
    await vi.waitFor(() => expect(mocks.execAdbShell).toHaveBeenCalled())
    const recording = startRecording()
    await new Promise((resolve) => setTimeout(resolve, 0))
    releaseKill()

    await restart
    const result = await recording
    expect(result.isError).not.toBe(true)
    expect(getSession(SERIAL)?.options).toMatchObject({
      maxSize: 720,
      stayAwake: true,
      audio: true,
    })
  })

  it("refuses to replace a session whose control socket dropped during another audio use", async () => {
    const existing = storeActive({ audio: true })
    const playback = { id: "playback", write: vi.fn(), end: vi.fn() }
    expect(attachAudioSink(SERIAL, playback)).toBe(true)
    existing.controlSocket = null

    const result = await startRecording()
    expect(result.isError).toBe(true)
    expect(message(result)).toContain("playback")
    expect(getSession(SERIAL)).toBe(existing)
    expect(playback.end).not.toHaveBeenCalled()
    expect(launch).not.toHaveBeenCalled()
  })

  it("keeps the conflicting audio settings message", async () => {
    storeActive({ audio: true, audioSource: "output", audioDup: false })
    const recording = { id: "recording", write: vi.fn(), end: vi.fn() }
    expect(attachAudioSink(SERIAL, recording)).toBe(true)

    const result = await callTool("start_audio_stream", {
      serial: SERIAL,
      audioSource: "mic",
    })
    expect(result.isError).toBe(true)
    expect(message(result)).toBe(
      `Failed to start audio stream: audio is already in use on ${SERIAL} ` +
        "(recording) with audioSource=output, audioDup=false; stop it first or " +
        "request the same audioSource/audioDup"
    )
    expect(recording.end).not.toHaveBeenCalled()
    expect(launch).not.toHaveBeenCalled()
  })

  describe("recording output path validation", () => {
    it("returns the absolute path for a good relative recording path", async () => {
      storeActive({ audio: true })
      const outputPath = path.join(dir, "relative-recording.wav")
      const result = await callTool("audio_record_start", {
        serial: SERIAL,
        localPath: path.relative(process.cwd(), outputPath),
        maxDuration: 1,
      })

      expect(result.isError).not.toBe(true)
      expect(result.structuredContent?.localPath).toBe(outputPath)
      expect(mocks.createRecordingSink).toHaveBeenCalledWith(SERIAL, outputPath, "wav")
    })

    // Given as is, ffmpeg would read "take" as a protocol.
    it.skipIf(process.platform === "win32")(
      "makes a relative name with a colon absolute before it reaches ffmpeg",
      async () => {
        storeActive({ audio: true })
        const result = await callTool("audio_record_start", {
          serial: SERIAL,
          localPath: "take:1.wav",
          maxDuration: 1,
        })

        const outputPath = path.join(process.cwd(), "take:1.wav")
        expect(result.isError).not.toBe(true)
        expect(result.structuredContent?.localPath).toBe(outputPath)
        expect(mocks.createRecordingSink).toHaveBeenCalledWith(SERIAL, outputPath, "wav")
      }
    )

    async function expectBadPath(
      outputPath: string,
      namedPath: string,
      reason: RegExp
    ): Promise<void> {
      const existing = storeActive({ audio: false })
      const result = await callTool("audio_record_start", {
        serial: SERIAL,
        localPath: outputPath,
        maxDuration: 1,
      })

      expect(result.isError).toBe(true)
      expect(message(result)).toContain(namedPath)
      expect(message(result)).toMatch(reason)
      expect(launch).not.toHaveBeenCalled()
      expect(getSession(SERIAL)).toBe(existing)
      expect(mocks.createRecordingSink).not.toHaveBeenCalled()
      expect(recordingSinks.has(SERIAL)).toBe(false)
    }

    it("rejects a folder that does not exist before restarting the session", async () => {
      const outputDir = path.join(dir, "missing")
      await expectBadPath(path.join(outputDir, "recording.wav"), outputDir, /does not exist/)
    })

    it("rejects a parent that is a file", async () => {
      const parent = path.join(dir, "parent-file")
      fs.writeFileSync(parent, "not a folder")
      await expectBadPath(path.join(parent, "recording.wav"), parent, /not a (?:folder|directory)/)
    })

    it("rejects the path of an existing folder", async () => {
      const outputPath = path.join(dir, "output-folder")
      fs.mkdirSync(outputPath)
      await expectBadPath(outputPath, outputPath, /is a (?:folder|directory)/)
    })

    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
      "rejects a folder without write permission",
      async () => {
        const outputDir = path.join(dir, "read-only-folder")
        fs.mkdirSync(outputDir, { mode: 0o555 })
        await expectBadPath(path.join(outputDir, "recording.wav"), outputDir, /not writable/)
      }
    )

    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
      "rejects an existing file without write permission",
      async () => {
        const outputPath = path.join(dir, "read-only-recording.wav")
        fs.writeFileSync(outputPath, "", { mode: 0o444 })
        await expectBadPath(outputPath, outputPath, /not writable/)
      }
    )
  })
})
