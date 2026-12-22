import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from "vitest"
import { EventEmitter } from "events"
import { PassThrough } from "stream"
import type { ChildProcess } from "child_process"
import * as fs from "fs"
import * as net from "net"
import * as os from "os"
import * as path from "path"
import { AUDIO_CODEC_ID_RAW } from "../src/utils/constants.js"

const mocks = vi.hoisted(() => ({
  execAdb: vi.fn(),
  execAdbShell: vi.fn(),
  resolveSerial: vi.fn(),
  getScreenSize: vi.fn(),
  isNetworkTransport: vi.fn(),
  spawn: vi.fn(),
}))

vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  execAdb: mocks.execAdb,
  execAdbShell: mocks.execAdbShell,
  resolveSerial: mocks.resolveSerial,
  getScreenSize: mocks.getScreenSize,
  isNetworkTransport: mocks.isNetworkTransport,
}))

vi.mock("child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("child_process")>(),
  spawn: mocks.spawn,
}))

const {
  __resetScrcpyDetectionCachesForTests,
  __setSessionLaunchForTests,
  closeSession,
  getSession,
  startSession,
  videoMetaLayout,
} = await import("../src/utils/scrcpy.js")
const {
  attachAudioSink,
  listAudioSinks,
  stopAudioHub,
} = await import("../src/utils/audio.js")

const SERIAL = "session-audio-start-device"
const JPEG_FRAME = Buffer.from([0xff, 0xd8, 0x01, 0xff, 0xd9])

function audioPacket(pcm: string): Buffer {
  const header = Buffer.alloc(12)
  header.writeUInt32BE(Buffer.byteLength(pcm), 8)
  return Buffer.concat([header, Buffer.from(pcm)])
}

function fakeProcess(): ChildProcess {
  const proc = new EventEmitter() as unknown as ChildProcess
  Object.assign(proc, {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    killed: false,
    unref: vi.fn(),
    kill: vi.fn(() => {
      proc.killed = true
      return true
    }),
  })
  return proc
}

describe("audio hub startup during launch", () => {
  let dir: string
  let tcpServer: net.Server
  let peers: net.Socket[]
  let serverProcess: ChildProcess | null
  let decoder: ChildProcess | null
  const savedServerPath = process.env.SCRCPY_SERVER_PATH
  const savedServerVersion = process.env.SCRCPY_SERVER_VERSION
  const savedLauncher = process.env.SCRCPY_MCP_LAUNCHER

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "scrcpy-mcp-session-audio-start-"))
    process.env.SCRCPY_SERVER_PATH = path.join(dir, "scrcpy-server")
    fs.writeFileSync(process.env.SCRCPY_SERVER_PATH, "")
    process.env.SCRCPY_SERVER_VERSION = "3.3.4"
    process.env.SCRCPY_MCP_LAUNCHER = "0"
  })

  beforeEach(async () => {
    __setSessionLaunchForTests(null)
    __resetScrcpyDetectionCachesForTests()
    peers = []
    serverProcess = null
    decoder = null

    mocks.execAdb.mockReset()
    mocks.execAdbShell.mockReset().mockResolvedValue("")
    mocks.resolveSerial.mockReset().mockResolvedValue(SERIAL)
    mocks.getScreenSize.mockReset().mockResolvedValue({ width: 720, height: 1600 })
    mocks.isNetworkTransport.mockReset().mockResolvedValue(false)
    mocks.spawn.mockReset()
    mocks.spawn.mockImplementation(() => {
      const proc = fakeProcess()
      if (!serverProcess) {
        serverProcess = proc
        queueMicrotask(() => proc.emit("spawn"))
      } else {
        decoder = proc
      }
      return proc
    })

    tcpServer = net.createServer((peer) => {
      peers.push(peer)
      peer.on("error", () => {})
      if (peers.length === 1) {
        peer.write(Buffer.alloc(1))
      } else if (peers.length === 3) {
        const layout = videoMetaLayout("3.3.4")
        const metadata = Buffer.alloc(layout.metaSize)
        metadata.write("test-device")
        metadata.writeUInt32BE(720, layout.widthOffset)
        metadata.writeUInt32BE(1600, layout.heightOffset)
        peers[0].write(metadata)
        const audioHeader = Buffer.alloc(4)
        audioHeader.writeUInt32BE(AUDIO_CODEC_ID_RAW)
        peers[1].write(audioHeader)
      }
    })
    await new Promise<void>((resolve) => tcpServer.listen(0, "127.0.0.1", resolve))
    const port = (tcpServer.address() as net.AddressInfo).port
    mocks.execAdb.mockImplementation(async (args: string[]) => ({
      stdout: args[2] === "forward" && args[3] === "tcp:0" ? `${port}\n` : "",
      stderr: "",
    }))
  })

  afterEach(async () => {
    __setSessionLaunchForTests(null)
    stopAudioHub(SERIAL)
    const session = getSession(SERIAL)
    if (session) await closeSession(SERIAL, session)
    for (const peer of peers) peer.destroy()
    await new Promise<void>((resolve) => tcpServer.close(() => resolve()))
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

  it("drops audio sent while the first video frame is still pending", async () => {
    const starting = startSession(SERIAL, { audio: true })
    await vi.waitFor(() => expect(decoder).not.toBeNull())

    peers[1].write(audioPacket("old!"))
    await new Promise((resolve) => setTimeout(resolve, 50))
    ;(decoder!.stdout as PassThrough).write(JPEG_FRAME)
    await starting

    const received: Buffer[] = []
    expect(attachAudioSink(SERIAL, {
      id: "clip",
      write: (chunk) => received.push(chunk),
      end: () => {},
    })).toBe(true)
    peers[1].write(audioPacket("live"))

    await vi.waitFor(() => expect(Buffer.concat(received).toString()).toContain("live"))
    expect(Buffer.concat(received).toString()).toBe("live")
  })

  it("leaves no hub when the server exits during the first-frame wait", async () => {
    const starting = startSession(SERIAL, { audio: true })
    await vi.waitFor(() => expect(decoder).not.toBeNull())
    const sink = { id: "recording", write: vi.fn(), end: vi.fn() }
    const attachedDuringWait = attachAudioSink(SERIAL, sink)

    serverProcess!.emit("exit", 1, null)
    await expect(starting).rejects.toThrow(/before sending a video frame/)

    expect(attachedDuringWait).toBe(true)
    expect(sink.end).toHaveBeenCalledTimes(1)
    expect(listAudioSinks(SERIAL)).toEqual([])
    expect(attachAudioSink(SERIAL, { id: "clip", write: () => {}, end: () => {} })).toBe(false)
  })
})
