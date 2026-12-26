import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Exercise the registered handler so the ADB fallback after a scrcpy failure
// follows the same path as a real MCP call.
const adb = vi.hoisted(() => ({
  execAdb: vi.fn(),
  execAdbShell: vi.fn(),
  getDeviceProperty: vi.fn(),
  resolveSerial: vi.fn(async () => "test-serial"),
}))
const scrcpy = vi.hoisted(() => ({
  hasActiveSession: vi.fn(() => false),
  setClipboardViaScrcpy: vi.fn(async () => {}),
}))

vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  ...adb,
}))
vi.mock("../src/utils/scrcpy.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/scrcpy.js")>(),
  ...scrcpy,
}))

const { SCRCPY_SET_CLIPBOARD_TEXT_MAX_BYTES } = await import("../src/utils/constants.js")
const { registerClipboardTools } = await import("../src/tools/clipboard.js")

type Result = {
  isError?: boolean
  content?: Array<{ type: string; text: string }>
  structuredContent?: { success?: boolean; source?: string; message?: string }
}
type Handler = (args: { text: string; paste?: boolean; serial?: string }) => Promise<Result>

const handlers = new Map<string, Handler>()
registerClipboardTools({
  registerTool: (name: string, _config: unknown, fn: Handler) => {
    handlers.set(name, fn)
  },
} as never)
const clipboardSet = handlers.get("clipboard_set")!

const text = "private clipboard text"
const base64Text = Buffer.from(text).toString("base64")
const noShellCommand = "No shell command implementation."
const logs: string[] = []

function resultText(result: Result): string {
  return result.content?.map((item) => item.text).join("\n") ?? ""
}

function mockCommandOutput(stdout: string, stderr = ""): void {
  adb.execAdb.mockResolvedValue({ stdout, stderr })
  // The old implementation used this stdout-only interface. Keeping both
  // mocks equivalent isolates the regression in how the answer is interpreted.
  adb.execAdbShell.mockResolvedValue(stdout.trim())
}

function mockCommandFailure(error: Error): void {
  adb.execAdb.mockRejectedValue(error)
  adb.execAdbShell.mockRejectedValue(error)
}

function adbFailure(stderr: string): Error {
  const command = `echo "${base64Text}" | base64 -d | cmd clipboard set`
  return new Error(
    `ADB command failed: adb -s test-serial shell ${command}\n${stderr}`,
    { cause: { stderr } }
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  logs.length = 0
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(" "))
  })
  adb.getDeviceProperty.mockResolvedValue("34")
  mockCommandOutput("")
  scrcpy.hasActiveSession.mockReturnValue(false)
  scrcpy.setClipboardViaScrcpy.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("clipboard_set ADB fallback", () => {
  it("reports a device without a clipboard shell command even when it exits 0", async () => {
    mockCommandOutput("", `${noShellCommand}\n`)

    const result = await clipboardSet({ text })

    expect(result.isError).toBe(true)
  })

  it("reports a clipboard command that exits non-zero", async () => {
    mockCommandFailure(adbFailure("Can't find service: clipboard\n"))

    const result = await clipboardSet({ text })

    expect(result.isError).toBe(true)
  })

  it("reports a clipboard broadcast that no app handled", async () => {
    adb.getDeviceProperty.mockResolvedValue("28")
    mockCommandOutput("Broadcast completed: result=0\n")

    const result = await clipboardSet({ text })

    expect(result.isError).toBe(true)
  })

  it("does not take another result code that starts with -1 for a confirmation", async () => {
    adb.getDeviceProperty.mockResolvedValue("28")
    mockCommandOutput("Broadcast completed: result=-10\n")

    const result = await clipboardSet({ text })

    expect(result.isError).toBe(true)
  })

  it("reports a missing clipboard shell command after scrcpy fails", async () => {
    scrcpy.hasActiveSession.mockReturnValue(true)
    scrcpy.setClipboardViaScrcpy.mockRejectedValueOnce(new Error("control socket closed"))
    mockCommandOutput("", `${noShellCommand}\n`)

    const result = await clipboardSet({ text })

    expect(scrcpy.setClipboardViaScrcpy).toHaveBeenCalledOnce()
    expect(result.isError).toBe(true)
  })

  it("sets the clipboard through a shell command that exits 0 without errors", async () => {
    mockCommandOutput("")

    const result = await clipboardSet({ text })

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toMatchObject({ success: true, source: "adb" })
  })

  it("sets the clipboard through a broadcast an app confirms", async () => {
    adb.getDeviceProperty.mockResolvedValue("28")
    mockCommandOutput('Broadcast completed: result=-1, data="Text is copied into clipboard."\n')

    const result = await clipboardSet({ text })

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toMatchObject({ success: true, source: "adb" })
  })

  it("includes the device error and start_session when the shell command is missing", async () => {
    mockCommandOutput("", `${noShellCommand}\n`)

    const result = await clipboardSet({ text })

    expect(resultText(result)).toContain(noShellCommand)
    expect(resultText(result)).toContain("start_session")
  })

  it("explains that no app handled the broadcast and points to start_session", async () => {
    adb.getDeviceProperty.mockResolvedValue("28")
    mockCommandOutput("Broadcast completed: result=0\n")

    const result = await clipboardSet({ text })

    expect(resultText(result)).toMatch(/no app handled the clipboard broadcast/i)
    expect(resultText(result)).toContain("start_session")
  })

  it("keeps the base64 clipboard text out of ADB errors and logs", async () => {
    mockCommandFailure(adbFailure("Error: clipboard service unavailable\n"))

    const result = await clipboardSet({ text })

    expect(resultText(result)).toContain("Error: clipboard service unavailable")
    expect(resultText(result)).not.toContain(base64Text)
    expect(logs.join("\n")).not.toContain(base64Text)
  })

  // Without stderr, execAdb() falls back to Node's message, which repeats the
  // whole command after the newline.
  it("keeps the base64 clipboard text out when the command fails without error output", async () => {
    const command = `adb -s test-serial shell echo "${base64Text}" | base64 -d | cmd clipboard set`
    mockCommandFailure(new Error(
      `ADB command failed: ${command}\nCommand failed: ${command}`,
      { cause: { stderr: "", message: `Command failed: ${command}` } }
    ))

    const result = await clipboardSet({ text })

    expect(result.isError).toBe(true)
    expect(resultText(result)).toContain("start_session")
    expect(resultText(result)).not.toContain(base64Text)
    expect(logs.join("\n")).not.toContain(base64Text)
  })
})

describe("clipboard_set with a session", () => {
  beforeEach(() => {
    scrcpy.hasActiveSession.mockReturnValue(true)
  })

  it("sends as much as one clipboard message takes", async () => {
    const result = await clipboardSet({ text: "a".repeat(SCRCPY_SET_CLIPBOARD_TEXT_MAX_BYTES) })

    expect(result.structuredContent).toMatchObject({ success: true, source: "scrcpy" })
    expect(scrcpy.setClipboardViaScrcpy).toHaveBeenCalledOnce()
  })

  // Counted in UTF-8 bytes: "ñ" takes two.
  it("refuses longer text without sending it over scrcpy or ADB", async () => {
    const result = await clipboardSet({ text: "ñ".repeat(SCRCPY_SET_CLIPBOARD_TEXT_MAX_BYTES / 2 + 1) })

    expect(result.isError).toBe(true)
    expect(resultText(result)).toContain("262132 bytes (max 262130)")
    expect(scrcpy.setClipboardViaScrcpy).not.toHaveBeenCalled()
    expect(adb.execAdb).not.toHaveBeenCalled()
    expect(adb.execAdbShell).not.toHaveBeenCalled()
  })
})
