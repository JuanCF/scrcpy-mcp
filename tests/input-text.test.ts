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

const { inputTextCommand, registerInputTools } = await import("../src/tools/input.js")
const {
  closeSession,
  getSession,
  serializeInjectText,
  __storeSessionForTests,
} = await import("../src/utils/scrcpy.js")
const { CONTROL_MSG_TYPE_SET_CLIPBOARD, SCRCPY_SET_CLIPBOARD_TEXT_MAX_BYTES } = await import("../src/utils/constants.js")
type ScrcpySession = Parameters<typeof __storeSessionForTests>[0]

type Result = {
  content: Array<{ text: string }>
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
const inputText = (text: string) => handlers.get("input_text")!({ text, serial: SERIAL })

const SERIAL = "test-serial"

function storeSession({ destroyed = false } = {}) {
  const writes: Buffer[] = []
  const controlSocket = {
    destroyed,
    write: vi.fn((message: Buffer) => {
      writes.push(Buffer.from(message))
    }),
    destroy: vi.fn(),
  }
  const session = {
    serial: SERIAL,
    scid: 1,
    port: null,
    controlSocket,
    videoSocket: null,
    audioSocket: null,
    videoProcess: null,
    screenSize: { width: 720, height: 1600 },
    frameSize: { width: 360, height: 800 },
  } as unknown as ScrcpySession
  __storeSessionForTests(session)
  return { controlSocket, writes }
}

function parseSetClipboard(message: Buffer) {
  return {
    type: message.readUInt8(0),
    paste: message.readUInt8(9),
    length: message.readUInt32BE(10),
    text: message.subarray(14).toString("utf8"),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  adb.execAdb.mockResolvedValue({ stdout: "", stderr: "" })
  adb.execAdbShell.mockResolvedValue("")
  adb.getDeviceProperty.mockResolvedValue("34")
})

afterEach(async () => {
  const session = getSession(SERIAL)
  if (session) await closeSession(SERIAL, session)
})

describe("input_text with a session", () => {
  it("types ç, Ç and ß without checking paste support", async () => {
    const { writes } = storeSession()
    const text = "çÇß"

    const result = await inputText(text)

    expect(writes).toEqual([serializeInjectText(text)])
    expect(result.structuredContent?.message).toBe(`Typed: "${text}"`)
    expect(adb.getDeviceProperty).not.toHaveBeenCalled()
  })

  it("types 100 bytes as one message and leaves the clipboard alone", async () => {
    const { writes } = storeSession()
    const text = "ñ".repeat(50)

    const result = await inputText(text)

    expect(writes).toEqual([serializeInjectText(text)])
    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual({
      success: true,
      message: `Typed: "${text}"`,
      source: "scrcpy",
    })
    expect(adb.getDeviceProperty).not.toHaveBeenCalled()
    expect(adb.execAdbShell).not.toHaveBeenCalled()
  })

  it.each([
    { name: "inverted punctuation", text: "¿Qué tal?", bytes: 11 },
    { name: "emoji", text: "hi 👋", bytes: 7 },
    { name: "Hangul", text: "한글", bytes: 6 },
    { name: "101 bytes", text: "ñ".repeat(50) + "a", bytes: 101 },
    { name: "102 bytes in 51 characters", text: "ñ".repeat(51), bytes: 102 },
    { name: "3,000 accented bytes", text: "áéíóú".repeat(300), bytes: 3000 },
    { name: "1,000 ASCII characters", text: "abcde fghi".repeat(100), bytes: 1000 },
  ])("pastes $name as one message", async ({ text, bytes }) => {
    const { writes } = storeSession()

    const result = await inputText(text)

    expect(writes.map(parseSetClipboard)).toEqual([
      { type: CONTROL_MSG_TYPE_SET_CLIPBOARD, paste: 1, length: bytes, text },
    ])
    expect(result.isError).not.toBe(true)
    expect(result.structuredContent?.source).toBe("scrcpy")
    expect(result.structuredContent?.message).toMatch(/^Pasted\b.*replaced the device clipboard/)
    expect(result.structuredContent?.message).toContain(text)
    expect(adb.execAdbShell).not.toHaveBeenCalled()
  })

  it("pastes as much as one clipboard message takes", async () => {
    const { writes } = storeSession()

    const result = await inputText("a".repeat(SCRCPY_SET_CLIPBOARD_TEXT_MAX_BYTES))

    expect(writes.map((message) => message.length)).toEqual([1 << 18])
    expect(result.structuredContent?.source).toBe("scrcpy")
  })

  it("refuses text that is too long for one clipboard message, without sending any", async () => {
    const { writes } = storeSession()

    const result = await inputText("a".repeat(SCRCPY_SET_CLIPBOARD_TEXT_MAX_BYTES + 1))

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain("262131 bytes (max 262130)")
    expect(writes).toEqual([])
    expect(adb.execAdbShell).not.toHaveBeenCalled()
  })

  it("pastes when the Android version is not a number", async () => {
    const { writes } = storeSession()
    adb.getDeviceProperty.mockResolvedValue("")

    const result = await inputText("ñ".repeat(51))

    expect(writes.map((message) => message.readUInt8(0))).toEqual([CONTROL_MSG_TYPE_SET_CLIPBOARD])
    expect(result.structuredContent?.source).toBe("scrcpy")
  })

  it("pastes when the Android version cannot be read, after 2 s at most", async () => {
    const { writes } = storeSession()
    adb.getDeviceProperty.mockRejectedValue(new Error("timed out"))

    const result = await inputText("ñ".repeat(51))

    expect(adb.getDeviceProperty).toHaveBeenCalledWith(SERIAL, "ro.build.version.sdk", 2000)
    expect(writes.map((message) => message.readUInt8(0))).toEqual([CONTROL_MSG_TYPE_SET_CLIPBOARD])
    expect(result.structuredContent?.source).toBe("scrcpy")
    expect(adb.execAdbShell).not.toHaveBeenCalled()
  })
})

describe("input_text when the text cannot be pasted", () => {
  const text = "a".repeat(400)

  async function expectTypedThroughAdb() {
    const result = await inputText(text)

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual({
      success: true,
      message: `Typed: "${text}"`,
      source: "adb",
    })
    expect(adb.execAdbShell).toHaveBeenCalledTimes(1)
    expect(adb.execAdbShell).toHaveBeenCalledWith(SERIAL, inputTextCommand(text))
  }

  it.each(["", "24invalid", null])("keeps the clipboard intact for short text with SDK %j", async (sdk) => {
    const { writes } = storeSession()
    if (sdk === null) adb.getDeviceProperty.mockRejectedValue(new Error("timed out"))
    else adb.getDeviceProperty.mockResolvedValue(sdk)

    const result = await inputText("hi 👋")

    expect(writes).toEqual([serializeInjectText("hi 👋")])
    expect(result.structuredContent?.message).toContain("may be missing: 👋")
  })

  it("warns about characters that may be skipped on Android 6", async () => {
    const { writes } = storeSession()
    adb.getDeviceProperty.mockResolvedValue("23")
    const text = "¡Hola! 👋"

    const result = await inputText(text)

    expect(writes).toEqual([serializeInjectText(text)])
    expect(result.structuredContent?.message).toContain("may be missing: ¡👋")
  })

  it("types 200 accented bytes through the session on Android 6", async () => {
    const { writes } = storeSession()
    adb.getDeviceProperty.mockResolvedValue("23")
    const accented = "ñ".repeat(100)

    const result = await inputText(accented)

    expect(writes).toEqual([serializeInjectText(accented)])
    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual({
      success: true,
      message: `Typed: "${accented}"`,
      source: "scrcpy",
    })
    expect(adb.execAdbShell).not.toHaveBeenCalled()
  })

  it("sends 400 characters through ADB on Android 6 without touching the clipboard", async () => {
    const { writes } = storeSession()
    adb.getDeviceProperty.mockResolvedValue("23")

    await expectTypedThroughAdb()
    expect(adb.getDeviceProperty).toHaveBeenCalledWith(SERIAL, "ro.build.version.sdk", 2000)
    expect(writes).toEqual([])
  })

  it("goes through ADB when the control socket is closed", async () => {
    const { writes } = storeSession({ destroyed: true })

    await expectTypedThroughAdb()
    expect(writes).toEqual([])
  })

  it("goes through ADB when the message cannot be sent", async () => {
    const { controlSocket } = storeSession()
    controlSocket.write.mockImplementation(() => {
      throw new Error("write failed")
    })

    await expectTypedThroughAdb()
  })

  it("gives an error when ADB cannot type the text either", async () => {
    storeSession()
    adb.getDeviceProperty.mockResolvedValue("23")
    adb.execAdbShell.mockRejectedValue(new Error("input failed"))

    const result = await inputText("ñ".repeat(200))

    expect(result.isError).toBe(true)
  })
})
