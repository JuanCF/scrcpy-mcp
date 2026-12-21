import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from "vitest"
import { EventEmitter } from "events"
import { z } from "zod"
import * as fs from "fs"
import * as net from "net"
import * as os from "os"
import * as path from "path"
import type { ScrcpySession, ScrcpySessionOptions } from "../src/utils/scrcpy.js"
import type { AudioSink, AudioSinkKind } from "../src/utils/audio.js"

const mocks = vi.hoisted(() => ({
  execAdb: vi.fn(),
  execAdbShell: vi.fn(),
  resolveSerial: vi.fn(),
}))

vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  execAdb: mocks.execAdb,
  execAdbShell: mocks.execAdbShell,
  resolveSerial: mocks.resolveSerial,
}))

const {
  __setSessionLaunchForTests,
  __storeSessionForTests,
  closeSession,
  getSession,
} = await import("../src/utils/scrcpy.js")
const {
  attachAudioSink,
  claimAudioSink,
  listAudioUsers,
  releaseAudioSink,
  startAudioHub,
  stopAudioHub,
} = await import("../src/utils/audio.js")
const { registerSessionTools } = await import("../src/tools/session.js")

const SERIAL = "options-device"
let nextScid = 1

interface StartResult {
  content: Array<{ text: string }>
  structuredContent?: { status: string }
  isError?: boolean
}
type StartHandler = (args: Record<string, unknown>) => Promise<StartResult>

let startHandler!: StartHandler
let startShape!: z.ZodRawShape
registerSessionTools({
  registerTool: (
    name: string,
    config: { inputSchema: z.ZodRawShape },
    handler: StartHandler
  ) => {
    if (name !== "start_session") return
    startShape = config.inputSchema
    startHandler = handler
  },
} as never)

async function callStart(args: Record<string, unknown> = {}): Promise<StartResult> {
  const parsed = z.object(startShape).parse(args) as Record<string, unknown>
  return startHandler(parsed)
}

function message(result: StartResult): string {
  return JSON.parse(result.content[0].text).message as string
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

function storeActive(options: ScrcpySessionOptions): ScrcpySession {
  const session = makeSession(options)
  __storeSessionForTests(session)
  return session
}

function attachUser(kind: AudioSinkKind): AudioSink & { end: ReturnType<typeof vi.fn> } {
  const socket = new EventEmitter() as unknown as net.Socket
  socket.resume = vi.fn()
  startAudioHub(SERIAL, socket)
  const sink = { id: kind, write: vi.fn(), end: vi.fn() }
  expect(attachAudioSink(SERIAL, sink)).toBe(true)
  return sink
}

describe("start_session options and audio users", () => {
  const launch = vi.fn<(serial: string, options: ScrcpySessionOptions) => Promise<ScrcpySession>>()
  let dir: string
  const savedServerPath = process.env.SCRCPY_SERVER_PATH

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "scrcpy-mcp-options-"))
    const serverPath = path.join(dir, "scrcpy-server")
    fs.writeFileSync(serverPath, "")
    process.env.SCRCPY_SERVER_PATH = serverPath
  })

  beforeEach(() => {
    launch.mockReset()
    launch.mockImplementation(async (_serial, options) => {
      const session = makeSession(options)
      __storeSessionForTests(session)
      return session
    })
    __setSessionLaunchForTests(launch)
    mocks.execAdb.mockReset()
    mocks.execAdb.mockResolvedValue({ stdout: "", stderr: "" })
    mocks.execAdbShell.mockReset()
    mocks.execAdbShell.mockResolvedValue("")
    mocks.resolveSerial.mockReset()
    mocks.resolveSerial.mockImplementation(async (serial?: string) => serial ?? SERIAL)
  })

  afterEach(async () => {
    __setSessionLaunchForTests(null)
    for (const kind of ["recording", "playback", "clip"] as const) {
      releaseAudioSink(SERIAL, kind)
    }
    stopAudioHub(SERIAL)
    const session = getSession(SERIAL)
    if (session) await closeSession(SERIAL, session)
  })

  afterAll(() => {
    if (savedServerPath === undefined) delete process.env.SCRCPY_SERVER_PATH
    else process.env.SCRCPY_SERVER_PATH = savedServerPath
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it("reuses an active session with no options and keeps its maxSize", async () => {
    const existing = storeActive({ maxSize: 720 })

    const result = await callStart()
    expect(result.isError).not.toBe(true)
    expect(getSession(SERIAL)).toBe(existing)
    expect(getSession(SERIAL)?.options.maxSize).toBe(720)
    expect(launch).not.toHaveBeenCalled()
  })

  it("reuses the session when an option is already set", async () => {
    const existing = storeActive({ stayAwake: true })

    const result = await callStart({ stayAwake: true })
    expect(result.isError).not.toBe(true)
    expect(getSession(SERIAL)).toBe(existing)
    expect(launch).not.toHaveBeenCalled()
  })

  it("restarts one changed option with every other option unchanged", async () => {
    const existing = storeActive({ maxSize: 720, stayAwake: false })

    const result = await callStart({ stayAwake: true })
    const current = getSession(SERIAL)
    expect(result.isError).not.toBe(true)
    expect(current).not.toBe(existing)
    expect(current?.options).toMatchObject({ maxSize: 720, stayAwake: true })
  })

  it("applies documented defaults to a first session", async () => {
    const result = await callStart()

    expect(result.isError).not.toBe(true)
    expect(launch).toHaveBeenCalledWith(SERIAL, expect.objectContaining({
      maxSize: 1024,
      maxFps: 30,
      audio: false,
    }), expect.any(String))
  })

  it("applies defaults rather than old options after the connection dropped", async () => {
    const existing = storeActive({ maxSize: 720, audio: true })
    existing.controlSocket = null

    const result = await callStart()
    const current = getSession(SERIAL)
    expect(result.isError).not.toBe(true)
    expect(current).not.toBe(existing)
    expect(current?.options).toMatchObject({ maxSize: 1024, audio: false })
  })

  it("a plain start reuses the session and lets a recording go on", async () => {
    const existing = storeActive({ audio: true, stayAwake: false })
    const recording = attachUser("recording")

    const result = await callStart()
    expect(result.isError).not.toBe(true)
    expect(getSession(SERIAL)).toBe(existing)
    expect(recording.end).not.toHaveBeenCalled()
    expect(launch).not.toHaveBeenCalled()
  })

  it("refuses a changed option during a recording and says how to stop it", async () => {
    const existing = storeActive({ audio: true, stayAwake: false })
    const recording = attachUser("recording")

    const result = await callStart({ stayAwake: true })
    expect(result.isError).toBe(true)
    expect(message(result)).toContain("recording")
    expect(message(result)).toContain("audio_record_stop")
    expect(getSession(SERIAL)).toBe(existing)
    expect(recording.end).not.toHaveBeenCalled()
    expect(launch).not.toHaveBeenCalled()
  })

  it("refuses to turn audio off during a live stream", async () => {
    const existing = storeActive({ audio: true })
    const playback = attachUser("playback")

    const result = await callStart({ audio: false })
    expect(result.isError).toBe(true)
    expect(message(result)).toMatch(/stream/i)
    expect(message(result)).toContain("stop_audio_stream")
    expect(getSession(SERIAL)).toBe(existing)
    expect(playback.end).not.toHaveBeenCalled()
    expect(launch).not.toHaveBeenCalled()
  })

  it("refuses a restart while an audio recording is still starting", async () => {
    const existing = storeActive({ audio: true, stayAwake: false })
    expect(claimAudioSink(SERIAL, "recording")).toBe(true)

    const result = await callStart({ stayAwake: true })
    expect(result.isError).toBe(true)
    expect(message(result)).toContain("recording")
    expect(message(result)).toContain("audio_record_stop")
    expect(getSession(SERIAL)).toBe(existing)
    expect(listAudioUsers(SERIAL)).toContain("recording")
    expect(launch).not.toHaveBeenCalled()
  })

  it("refuses to replace a session whose control socket dropped during a recording", async () => {
    const existing = storeActive({ audio: true })
    const recording = attachUser("recording")
    existing.controlSocket = null

    const result = await callStart()
    expect(result.isError).toBe(true)
    expect(message(result)).toContain("audio_record_stop")
    expect(getSession(SERIAL)).toBe(existing)
    expect(recording.end).not.toHaveBeenCalled()
    expect(launch).not.toHaveBeenCalled()
  })

  it("tells a caller restarting during clip capture to wait for it", async () => {
    storeActive({ audio: true, stayAwake: false })
    expect(claimAudioSink(SERIAL, "clip")).toBe(true)

    const result = await callStart({ stayAwake: true })
    expect(result.isError).toBe(true)
    expect(message(result)).toContain("clip")
    expect(message(result)).toMatch(/wait.*finish/i)
    expect(launch).not.toHaveBeenCalled()
  })

  it("restarts without audio when audio is not in use", async () => {
    const existing = storeActive({ audio: true })

    const result = await callStart({ audio: false })
    const current = getSession(SERIAL)
    expect(result.isError).not.toBe(true)
    expect(current).not.toBe(existing)
    expect(current?.options.audio).toBe(false)
    expect(launch).toHaveBeenCalledTimes(1)
  })
})
