import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Routes through the registered screen_on handler, with adb replaced and a
// real stored session whose control socket records the protocol messages.
const adb = vi.hoisted(() => ({
  execAdb: vi.fn(),
  execAdbShell: vi.fn(),
  resolveSerial: vi.fn(async () => "test-serial"),
}))

vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  ...adb,
}))

const { registerDeviceTools } = await import("../src/tools/device.js")
const {
  closeSession,
  getSession,
  serializeInjectKeycode,
  serializeSetDisplayPower,
  __storeSessionForTests,
} = await import("../src/utils/scrcpy.js")
const { ACTION_DOWN, ACTION_UP } = await import("../src/utils/constants.js")
type ScrcpySession = Parameters<typeof __storeSessionForTests>[0]

type Result = {
  isError?: boolean
  structuredContent?: { success?: boolean; message?: string }
}
type Handler = (args: { serial?: string }) => Promise<Result>

const handlers = new Map<string, Handler>()
registerDeviceTools({
  registerTool: (name: string, _config: unknown, fn: Handler) => {
    handlers.set(name, fn)
  },
} as never)
const screenOn = handlers.get("screen_on")!

const SERIAL = "test-serial"
const KEYCODE_WAKEUP = 224

function storeSession() {
  const writes: Buffer[] = []
  const controlSocket = {
    destroyed: false,
    write: vi.fn((message: Buffer) => {
      writes.push(Buffer.from(message))
    }),
    destroy: vi.fn(),
  }
  const session = {
    serial: SERIAL,
    scid: 1,
    controlSocket,
    videoSocket: null,
    audioSocket: null,
    videoProcess: null,
    viewerProcess: null,
  } as unknown as ScrcpySession
  __storeSessionForTests(session)
  return { controlSocket, writes }
}

beforeEach(() => {
  vi.clearAllMocks()
  adb.execAdb.mockResolvedValue({ stdout: "", stderr: "" })
  adb.execAdbShell.mockResolvedValue("")
})

afterEach(async () => {
  const session = getSession(SERIAL)
  if (session) await closeSession(SERIAL, session)
})

describe("screen_on", () => {
  it("turns the panel on and then sends WAKEUP down and up through a session", async () => {
    const { writes } = storeSession()

    const result = await screenOn({})

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual({ success: true, message: expect.any(String) })
    expect(writes).toEqual([
      serializeSetDisplayPower(true),
      serializeInjectKeycode(ACTION_DOWN, KEYCODE_WAKEUP),
      serializeInjectKeycode(ACTION_UP, KEYCODE_WAKEUP),
    ])
    expect(adb.execAdb).not.toHaveBeenCalled()
    expect(adb.execAdbShell).not.toHaveBeenCalled()
  })

  it("sends KEYCODE_WAKEUP through adb without a session", async () => {
    const result = await screenOn({})

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual({ success: true, message: expect.any(String) })
    expect(adb.execAdbShell).toHaveBeenCalledWith(SERIAL, "input keyevent KEYCODE_WAKEUP")
  })

  it("does not report scrcpy success when the socket closes after the panel message", async () => {
    const { controlSocket } = storeSession()
    controlSocket.write.mockImplementation(() => {
      controlSocket.destroyed = true
    })

    const result = await screenOn({})

    expect(result.isError).toBe(true)
    expect(result.structuredContent?.success).not.toBe(true)
    expect(adb.execAdbShell).not.toHaveBeenCalled()
  })
})
