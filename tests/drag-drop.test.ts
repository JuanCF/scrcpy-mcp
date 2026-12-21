import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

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
const { ACTION_DOWN, ACTION_MOVE, ACTION_UP } = await import("../src/utils/constants.js")
type ScrcpySession = Parameters<typeof __storeSessionForTests>[0]

type Result = {
  isError?: boolean
  structuredContent?: { success?: boolean; message?: string; source?: string }
}
type Handler = (args: Record<string, unknown>) => Promise<Result>

const handlers = new Map<string, Handler>()
registerInputTools({
  registerTool: (name: string, _config: unknown, fn: Handler) => {
    handlers.set(name, fn)
  },
} as never)
const dragDrop = handlers.get("drag_drop")!
const swipe = handlers.get("swipe")!

const SERIAL = "test-serial"
const LONG_PRESS_COMMAND = "settings get secure long_press_timeout"
const SETTINGS_TIMEOUT_MS = 2000
// Direct handler calls bypass the schema, so supply its 300 ms default.
const DRAG_ARGS = {
  startX: 100,
  startY: 200,
  endX: 300,
  endY: 600,
  duration: 300,
  serial: SERIAL,
}
const POINTER_ID = BigInt(-2)
const DOWN = serializeInjectTouchEvent(ACTION_DOWN, POINTER_ID, 50, 100, 360, 800, 1)
const UP = serializeInjectTouchEvent(ACTION_UP, POINTER_ID, 150, 300, 360, 800, 0)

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

async function expectSessionDrag(setting: string | Error, hold: number, duration?: number) {
  const { writes } = storeSession()
  mockLongPressTimeout(setting)
  const args = duration === undefined ? DRAG_ARGS : { ...DRAG_ARGS, duration }

  const pending = dragDrop(args)
  await vi.advanceTimersByTimeAsync(0)
  expect(writes).toEqual([DOWN])

  await vi.advanceTimersByTimeAsync(hold - 1)
  expect(writes).toEqual([DOWN])
  await vi.advanceTimersByTimeAsync(1)
  expect(writes).toEqual([DOWN])

  await vi.advanceTimersByTimeAsync(17)
  expect(writes.length).toBeGreaterThan(1)
  expect(writes[1][1]).toBe(ACTION_MOVE)

  await vi.runAllTimersAsync()
  const result = await pending
  expect(result.isError).not.toBe(true)
  expect(result.structuredContent).toEqual({
    success: true,
    message: expect.any(String),
    source: "scrcpy",
  })
  expect(writes.length).toBeGreaterThan(2)
  expect(writes.slice(1, -1).every((message) => message[1] === ACTION_MOVE)).toBe(true)
  expect(writes.at(-1)).toEqual(UP)
  expect(adb.execAdbShell).toHaveBeenCalledWith(SERIAL, LONG_PRESS_COMMAND, SETTINGS_TIMEOUT_MS)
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

describe("drag_drop with a session", () => {
  it.each([
    { setting: "500", hold: 800 },
    { setting: "1000", hold: 1300 },
  ])("holds for $hold ms when the long-press setting is $setting", async ({ setting, hold }) => {
    await expectSessionDrag(setting, hold)
  })

  it.each([
    { name: "null", setting: "null" },
    { name: "not positive", setting: "0" },
    { name: "unreadable", setting: new Error("settings failed") },
  ])("holds for 800 ms when the setting is $name", async ({ setting }) => {
    await expectSessionDrag(setting, 800)
  })

  it("holds and then moves when the duration is only 100 ms", async () => {
    await expectSessionDrag("500", 800, 100)
  })
})

describe("swipe with a session", () => {
  it("starts moving after one step without reading the long-press setting", async () => {
    const { writes } = storeSession()

    const pending = swipe({
      x1: DRAG_ARGS.startX,
      y1: DRAG_ARGS.startY,
      x2: DRAG_ARGS.endX,
      y2: DRAG_ARGS.endY,
      duration: DRAG_ARGS.duration,
      serial: SERIAL,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(writes).toEqual([DOWN])

    await vi.advanceTimersByTimeAsync(17)
    expect(writes.length).toBeGreaterThan(1)
    expect(writes[1][1]).toBe(ACTION_MOVE)
    expect(adb.execAdbShell).not.toHaveBeenCalled()

    await vi.runAllTimersAsync()
    const result = await pending
    expect(result.isError).not.toBe(true)
    expect(writes.at(-1)).toEqual(UP)
  })
})

describe("drag_drop without a session", () => {
  it("adds the hold to the input draganddrop duration", async () => {
    mockLongPressTimeout("500")

    const result = await dragDrop(DRAG_ARGS)

    expect(result.isError).not.toBe(true)
    expect(adb.execAdbShell).toHaveBeenCalledWith(SERIAL, LONG_PRESS_COMMAND, SETTINGS_TIMEOUT_MS)
    expect(adb.execAdbShell).toHaveBeenCalledWith(
      SERIAL,
      "input draganddrop 100 200 300 600 1100"
    )
  })

  it.each([
    { sdk: "26", setting: "50", total: 1000 },
    { sdk: "30", setting: "50", total: 1000 },
    { sdk: "30", setting: "1000", total: 1600 },
    { sdk: "31", setting: "50", total: 650 },
    { sdk: "31", setting: "1000", total: 1600 },
  ])("sends $total ms on SDK $sdk when the setting is $setting", async ({ sdk, setting, total }) => {
    adb.getDeviceProperty.mockResolvedValue(sdk)
    mockLongPressTimeout(setting)

    const result = await dragDrop(DRAG_ARGS)

    expect(result.isError).not.toBe(true)
    expect(adb.execAdbShell).toHaveBeenCalledWith(
      SERIAL,
      `input draganddrop 100 200 300 600 ${total}`
    )
  })

  it("keeps the swipe fallback duration unchanged on SDK 25", async () => {
    adb.getDeviceProperty.mockResolvedValue("25")

    const result = await dragDrop(DRAG_ARGS)

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent?.message).toContain("(swipe fallback)")
    expect(adb.execAdbShell).toHaveBeenCalledWith(
      SERIAL,
      "input swipe 100 200 300 600 300"
    )
    expect(adb.execAdbShell).not.toHaveBeenCalledWith(
      SERIAL,
      expect.stringContaining("input draganddrop")
    )
  })
})
