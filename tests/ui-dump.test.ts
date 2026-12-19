import { beforeEach, describe, expect, it, vi } from "vitest"

const adb = vi.hoisted(() => ({
  execAdbShell: vi.fn(),
  resolveSerial: vi.fn(async () => "test-serial"),
}))

vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  ...adb,
}))

const { registerUiTools } = await import("../src/tools/ui.js")

interface Result {
  content: { type: string; text: string }[]
  structuredContent?: {
    format?: string
    compact?: string
    xml?: string
    count?: number
    elements?: unknown[]
  }
  isError?: boolean
}

type Handler = (args: Record<string, unknown>) => Promise<Result>

const handlers = new Map<string, Handler>()
registerUiTools({
  registerTool: (name: string, _config: unknown, fn: Handler) => {
    handlers.set(name, fn)
  },
} as never)
const uiDump = handlers.get("ui_dump")!
const uiFindElement = handlers.get("ui_find_element")!

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<hierarchy rotation="0">
  <node text="Settings" resource-id="com.android.settings:id/settings" class="android.widget.TextView" package="com.android.settings" content-desc="" clickable="true" bounds="[0,0][100,100]" />
</hierarchy>`

function errorMessage(result: Result): string {
  return JSON.parse(result.content[0].text).message as string
}

function expectDumpAdvice(message: string): void {
  expect(message).toContain("screen may be changing")
  expect(message).toContain("another dump may be running")
  expect(message).toContain("retry")
  expect(message).toContain("screenshot")
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("failed UI dumps", () => {
  it("reports ui_dump as an error in either format when the screen never becomes idle", async () => {
    adb.execAdbShell.mockResolvedValue("ERROR: could not get idle state.\n")

    for (const format of ["compact", "xml"]) {
      const result = await uiDump({ format })

      expect(result.isError).toBe(true)
      expect(result.structuredContent).toBeUndefined()
      expect(result.content[0].text).not.toContain("<hierarchy")
    }
  })

  it("reports ui_find_element as an error without a match count when the screen never becomes idle", async () => {
    adb.execAdbShell.mockResolvedValue("ERROR: could not get idle state.\n")

    const result = await uiFindElement({ text: "Settings" })

    expect(result.isError).toBe(true)
    expect(result.structuredContent).toBeUndefined()
    expect(result.content[0].text).not.toContain("count")
  })

  it("reports a dump killed by another dump as an error", async () => {
    adb.execAdbShell.mockResolvedValue("Killed\n")

    const result = await uiDump({ format: "xml" })

    expect(result.isError).toBe(true)
    expect(result.structuredContent).toBeUndefined()
  })

  it("reports an incomplete hierarchy as an error", async () => {
    adb.execAdbShell.mockResolvedValue(`UI hierchary dumped to: /sdcard/.ui_dump.xml
<?xml version="1.0" encoding="UTF-8"?>
<hierarchy rotation="0"><node text="Settings" bounds="[0,0][100,100]" />`)

    const result = await uiDump({ format: "xml" })

    expect(result.isError).toBe(true)
    expect(result.structuredContent).toBeUndefined()
    const message = errorMessage(result)
    expect(message).toContain("cut off")
    expect(message).not.toContain("<node")
    expectDumpAdvice(message)
  })

  it("includes uiautomator's reason and recovery advice in the error", async () => {
    adb.execAdbShell.mockResolvedValue("ERROR: could not get idle state.\n")

    const result = await uiDump({ format: "xml" })

    expect(result.isError).toBe(true)
    const message = errorMessage(result)
    expect(message).toContain("ERROR: could not get idle state.")
    expectDumpAdvice(message)
  })

  it("says there was no output and includes recovery advice when uiautomator prints nothing", async () => {
    adb.execAdbShell.mockResolvedValue("")

    const result = await uiFindElement({ text: "Settings" })

    expect(result.isError).toBe(true)
    const message = errorMessage(result)
    expect(message).toContain("no output")
    expectDumpAdvice(message)
  })
})

describe("successful UI dumps", () => {
  it("returns count 0 and no elements when the screen was read and nothing matches", async () => {
    adb.execAdbShell.mockResolvedValue(XML)

    const result = await uiFindElement({ text: "Missing" })

    expect(result.isError).toBeUndefined()
    expect(result.structuredContent).toMatchObject({ count: 0, elements: [] })
  })

  it("returns only the XML document when a status line precedes the hierarchy", async () => {
    adb.execAdbShell.mockResolvedValue(`UI hierchary dumped to: /sdcard/.ui_dump.xml\n${XML}`)

    const result = await uiDump({ format: "xml" })

    expect(result.isError).toBeUndefined()
    expect(result.content[0].text).toBe(XML)
    expect(result.structuredContent).toEqual({ format: "xml", xml: XML })
    expect(adb.execAdbShell).toHaveBeenCalledWith(
      "test-serial",
      expect.stringMatching(/^uiautomator dump --compressed (\/sdcard\/\.ui_dump_[^ ]+\.xml) 2>&1; cat \1 2>\/dev\/null; rm -f \1$/),
    )
  })

  it("succeeds with a complete hierarchy and leaves out a warning", async () => {
    adb.execAdbShell.mockResolvedValue(`WARNING: waitForIdle timed out\n${XML}`)

    const result = await uiDump({ format: "xml" })

    expect(result.isError).toBeUndefined()
    expect(result.content[0].text).toBe(XML)
    expect(result.content[0].text).not.toContain("WARNING")
  })
})
