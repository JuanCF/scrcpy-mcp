import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

const adb = vi.hoisted(() => ({
  execAdb: vi.fn(),
  execAdbShell: vi.fn(),
  getDeviceProperty: vi.fn(),
  resolveSerial: vi.fn(async () => "test-serial"),
}))

vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  ...adb,
}))

const { registerInputTools } = await import("../src/tools/input.js")
const {
  closeSession,
  getSession,
  serializeInjectTouchEvent,
  __storeSessionForTests,
} = await import("../src/utils/scrcpy.js")
const { ACTION_DOWN, ACTION_UP } = await import("../src/utils/constants.js")
type ScrcpySession = Parameters<typeof __storeSessionForTests>[0]

type Result = {
  isError?: boolean
  structuredContent?: { success?: boolean; message?: string; source?: string }
}
type Handler = (args: Record<string, unknown>) => Promise<Result>
type ToolConfig = { inputSchema: z.ZodRawShape }

const handlers = new Map<string, Handler>()
const configs = new Map<string, ToolConfig>()
registerInputTools({
  registerTool: (name: string, config: unknown, fn: Handler) => {
    handlers.set(name, fn)
    configs.set(name, config as ToolConfig)
  },
} as never)
const longPressHandler = handlers.get("long_press")!

async function longPress(args: Record<string, unknown>): Promise<Result> {
  const parsed = z.object(configs.get("long_press")!.inputSchema).parse(args)
  return longPressHandler(parsed as Record<string, unknown>)
}

const SERIAL = "test-serial"
const LONG_PRESS_COMMAND = "settings get secure long_press_timeout"
const SETTINGS_TIMEOUT_MS = 2000
const POINTER_ID = BigInt(-2)
const DOWN = serializeInjectTouchEvent(ACTION_DOWN, POINTER_ID, 50, 100, 360, 800, 1)
const UP = serializeInjectTouchEvent(ACTION_UP, POINTER_ID, 50, 100, 360, 800, 0)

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
    screenSize: { width: 720, height: 1600 },
    frameSize: { width: 360, height: 800 },
  } as unknown as ScrcpySession
  __storeSessionForTests(session)
  return { controlSocket, writes }
}

function mockLongPressTimeout(value: string | Error) {
  adb.execAdbShell.mockImplementation(async (_serial: string, command: string) => {
    if (command !== LONG_PRESS_COMMAND) return ""
    if (value instanceof Error) throw value
    return value
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  adb.execAdb.mockResolvedValue({ stdout: "", stderr: "" })
  adb.execAdbShell.mockResolvedValue("")
  adb.getDeviceProperty.mockResolvedValue("34")
})

afterEach(async () => {
  await vi.runAllTimersAsync()
  vi.useRealTimers()
  const session = getSession(SERIAL)
  if (session) await closeSession(SERIAL, session)
})

describe("long_press with a session", () => {
  it.each([
    { setting: "500", hold: 600 },
    { setting: "1000", hold: 1100 },
  ])("holds for $hold ms when the long-press setting is $setting", async ({ setting, hold }) => {
    const { writes } = storeSession()
    mockLongPressTimeout(setting)

    const pending = longPress({ x: 100, y: 200, serial: SERIAL })
    await vi.advanceTimersByTimeAsync(0)
    expect(writes).toEqual([DOWN])

    await vi.advanceTimersByTimeAsync(hold - 1)
    expect(writes).toEqual([DOWN])
    await vi.advanceTimersByTimeAsync(1)
    expect(writes).toEqual([DOWN, UP])

    const result = await pending
    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual({
      success: true,
      message: `Long pressed at (100, 200) for ${hold}ms`,
      source: "scrcpy",
    })
    expect(adb.execAdbShell).toHaveBeenCalledWith(SERIAL, LONG_PRESS_COMMAND, SETTINGS_TIMEOUT_MS)
  })

  it.each([
    { name: "null", setting: "null" },
    { name: "not positive", setting: "0" },
    { name: "unreadable", setting: new Error("settings failed") },
  ])("holds for 600 ms when the setting is $name", async ({ setting }) => {
    const { writes } = storeSession()
    mockLongPressTimeout(setting)

    const pending = longPress({ x: 100, y: 200, serial: SERIAL })
    await vi.advanceTimersByTimeAsync(0)
    expect(writes).toEqual([DOWN])
    await vi.advanceTimersByTimeAsync(599)
    expect(writes).toEqual([DOWN])
    await vi.advanceTimersByTimeAsync(1)
    expect(writes).toEqual([DOWN, UP])

    await pending
    expect(adb.execAdbShell).toHaveBeenCalledWith(SERIAL, LONG_PRESS_COMMAND, SETTINGS_TIMEOUT_MS)
  })
})

describe("long_press without a session", () => {
  it.each([
    { setting: "500", hold: 600 },
    { setting: "1000", hold: 1100 },
  ])("uses $hold ms in the ADB swipe when the setting is $setting", async ({ setting, hold }) => {
    mockLongPressTimeout(setting)

    const result = await longPress({ x: 100, y: 200, serial: SERIAL })

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual({
      success: true,
      message: `Long pressed at (100, 200) for ${hold}ms`,
      source: "adb",
    })
    expect(adb.execAdbShell).toHaveBeenCalledWith(SERIAL, LONG_PRESS_COMMAND, SETTINGS_TIMEOUT_MS)
    expect(adb.execAdbShell).toHaveBeenCalledWith(
      SERIAL,
      `input swipe 100 200 100 200 ${hold}`
    )
  })

  it("falls back to 600 ms when the setting is unreadable", async () => {
    mockLongPressTimeout(new Error("settings failed"))

    const result = await longPress({ x: 100, y: 200, serial: SERIAL })

    expect(result.isError).not.toBe(true)
    expect(adb.execAdbShell).toHaveBeenCalledWith(
      SERIAL,
      "input swipe 100 200 100 200 600"
    )
  })

  it("keeps an explicit duration without reading the device setting", async () => {
    const result = await longPress({ x: 100, y: 200, duration: 500, serial: SERIAL })

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent?.message).toBe("Long pressed at (100, 200) for 500ms")
    expect(adb.execAdbShell).toHaveBeenCalledTimes(1)
    expect(adb.execAdbShell).toHaveBeenCalledWith(
      SERIAL,
      "input swipe 100 200 100 200 500"
    )
    expect(adb.execAdbShell).not.toHaveBeenCalledWith(
      SERIAL,
      LONG_PRESS_COMMAND,
      SETTINGS_TIMEOUT_MS
    )
  })
})