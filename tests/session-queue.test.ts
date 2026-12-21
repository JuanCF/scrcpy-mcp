import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from "vitest"
import { EventEmitter } from "events"
import type { ChildProcess } from "child_process"
import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import type { ScrcpySession, ScrcpySessionOptions } from "../src/utils/scrcpy.js"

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
  hasActiveSession,
  startSession,
  stopAllSessions,
  stopSession,
} = await import("../src/utils/scrcpy.js")

const DEVICE_A = "device-a"
const DEVICE_B = "device-b"
const serials = [DEVICE_A, DEVICE_B]
let nextScid = 1

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeSession(serial: string, options: ScrcpySessionOptions = {}): ScrcpySession {
  const controlSocket = {
    destroyed: false,
    destroy: vi.fn(() => { controlSocket.destroyed = true }),
  }
  return {
    serial,
    scid: nextScid++,
    port: null,
    controlSocket,
    videoSocket: null,
    audioSocket: null,
    videoProcess: null,
    frameBuffer: null,
    screenSize: { width: 720, height: 1600 },
    frameSize: { width: 720, height: 1600 },
    videoAvailable: false,
    audioAvailable: false,
    audioCodec: null,
    clipboardContent: null,
    options,
  } as unknown as ScrcpySession
}

function storeSession(session: ScrcpySession): ScrcpySession {
  __storeSessionForTests(session)
  return session
}

async function turn(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20))
}

describe("session operations queued per device", () => {
  const launch = vi.fn<(serial: string, options: ScrcpySessionOptions) => Promise<ScrcpySession>>()
  let dir: string
  const savedServerPath = process.env.SCRCPY_SERVER_PATH

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "scrcpy-mcp-queue-"))
    const serverPath = path.join(dir, "scrcpy-server")
    fs.writeFileSync(serverPath, "")
    process.env.SCRCPY_SERVER_PATH = serverPath
  })

  beforeEach(() => {
    launch.mockReset()
    launch.mockImplementation(async (serial, options) => storeSession(makeSession(serial, options)))
    __setSessionLaunchForTests(launch)
    mocks.execAdb.mockReset()
    mocks.execAdb.mockResolvedValue({ stdout: "", stderr: "" })
    mocks.execAdbShell.mockReset()
    mocks.execAdbShell.mockResolvedValue("")
    mocks.resolveSerial.mockReset()
    mocks.resolveSerial.mockImplementation(async (serial?: string) => serial ?? DEVICE_A)
  })

  afterEach(async () => {
    __setSessionLaunchForTests(null)
    for (const serial of serials) {
      const session = getSession(serial)
      if (session) await closeSession(serial, session)
    }
  })

  afterAll(() => {
    if (savedServerPath === undefined) delete process.env.SCRCPY_SERVER_PATH
    else process.env.SCRCPY_SERVER_PATH = savedServerPath
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it("lets two overlapping starts share one launched session", async () => {
    const gate = deferred<void>()
    const session = makeSession(DEVICE_A)
    launch.mockImplementation(async () => {
      await gate.promise
      return storeSession(session)
    })

    const first = startSession(DEVICE_A)
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1))
    const second = startSession(DEVICE_A)
    await turn()
    gate.resolve()

    const [firstSession, secondSession] = await Promise.all([first, second])
    expect(firstSession).toBe(session)
    expect(secondSession).toBe(session)
    expect(launch).toHaveBeenCalledTimes(1)
  })

  it("still attempts a start that was waiting behind a failed one", async () => {
    const failed = deferred<ScrcpySession>()
    const session = makeSession(DEVICE_A)
    launch.mockImplementationOnce(() => failed.promise)
      .mockImplementationOnce(async () => storeSession(session))

    const first = startSession(DEVICE_A)
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1))
    const second = startSession(DEVICE_A)
    await turn()
    const secondLaunchedEarly = launch.mock.calls.length > 1

    failed.reject(new Error("first start failed"))
    await expect(first).rejects.toThrow("first start failed")
    await expect(second).resolves.toBe(session)
    expect(secondLaunchedEarly).toBe(false)
    expect(launch).toHaveBeenCalledTimes(2)
  })

  it("stops a session whose start was under way when stop was called", async () => {
    const gate = deferred<void>()
    const session = makeSession(DEVICE_A)
    launch.mockImplementation(async () => {
      await gate.promise
      return storeSession(session)
    })

    const starting = startSession(DEVICE_A)
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1))
    const stopping = stopSession(DEVICE_A)
    await turn()
    gate.resolve()

    await expect(starting).resolves.toBe(session)
    await stopping
    expect(hasActiveSession(DEVICE_A)).toBe(false)
    expect(getSession(DEVICE_A)).toBeUndefined()
  })

  it("does not make one device wait for another", async () => {
    const gate = deferred<void>()
    const firstSession = makeSession(DEVICE_A)
    const secondSession = makeSession(DEVICE_B)
    launch.mockImplementation(async (serial) => {
      if (serial === DEVICE_A) {
        await gate.promise
        return storeSession(firstSession)
      }
      return storeSession(secondSession)
    })

    const first = startSession(DEVICE_A)
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1))
    const second = startSession(DEVICE_B)

    await expect(second).resolves.toBe(secondSession)
    expect(hasActiveSession(DEVICE_B)).toBe(true)
    expect(launch).toHaveBeenCalledTimes(2)
    gate.resolve()
    await expect(first).resolves.toBe(firstSession)
  })

  it("restarts an active session without waiting on its own queue", async () => {
    const first = await startSession(DEVICE_A, { maxSize: 720 })
    const second = await startSession(DEVICE_A, { stayAwake: true })

    expect(second).not.toBe(first)
    expect(launch).toHaveBeenCalledTimes(2)
    expect(hasActiveSession(DEVICE_A)).toBe(true)
  })

  it("closes a stored session whose connection dropped before replacing it", async () => {
    const old = makeSession(DEVICE_A, { maxSize: 720 })
    old.controlSocket = null
    old.port = 32123
    const decoder = new EventEmitter() as ChildProcess
    const destroyInput = vi.fn()
    Object.assign(decoder, {
      exitCode: null,
      signalCode: null,
      stdin: { destroy: destroyInput },
      kill: vi.fn(() => {
        decoder.signalCode = "SIGTERM"
        decoder.emit("exit")
        return true
      }),
    })
    old.videoProcess = decoder
    __storeSessionForTests(old)

    const replacement = await startSession(DEVICE_A)

    expect(replacement).not.toBe(old)
    expect(old.port).toBeNull()
    expect(old.videoProcess).toBeNull()
    expect(destroyInput).toHaveBeenCalledTimes(1)
    expect(decoder.kill).toHaveBeenCalledTimes(1)
    expect(mocks.execAdb).toHaveBeenCalledWith([
      "-s", DEVICE_A, "forward", "--remove", "tcp:32123",
    ])
  })

  it("refuses a waiting start when shutdown begins without launching it", async () => {
    const firstGate = deferred<void>()
    const waitingGate = deferred<void>()
    const session = makeSession(DEVICE_A)
    launch.mockImplementation(async () => {
      if (launch.mock.calls.length === 1) await firstGate.promise
      else await waitingGate.promise
      return storeSession(session)
    })

    const first = startSession(DEVICE_A)
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1))
    const second = startSession(DEVICE_A)
    await turn()
    const stopping = stopAllSessions()

    firstGate.resolve()
    waitingGate.resolve()
    await expect(first).resolves.toBe(session)
    const secondError = await second.then(() => null, (error: Error) => error)
    await stopping

    expect(secondError?.message).toMatch(/shutting down/)
    expect(launch).toHaveBeenCalledTimes(1)
    expect(getSession(DEVICE_A)).toBeUndefined()
  })
})
