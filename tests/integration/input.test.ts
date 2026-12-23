import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { connectClient, disconnectClient, callTool, expectActionOk, parseResult } from "./mcp-client.js"

describe("Input Tools Integration", () => {
  beforeAll(async () => {
    await connectClient()
  }, 30000)

  afterAll(async () => {
    await disconnectClient()
  })

  describe("screen_on", () => {
    it("should turn screen on", async () => {
      const result = await callTool("screen_on")
      const text = String(parseResult(result))
      expect(text).toContain("on")
    })
  })

  describe("key_event", () => {
    it("should send HOME key event", async () => {
      const result = await callTool("key_event", { keycode: "HOME" })
      const text = String(parseResult(result))
      expect(text).toContain("HOME")
    })

    it("should send BACK key event", async () => {
      const result = await callTool("key_event", { keycode: "BACK" })
      const text = String(parseResult(result))
      expect(text).toContain("BACK")
    })
  })

  describe("tap", () => {
    it("should tap at coordinates", async () => {
      const result = await callTool("tap", { x: 500, y: 500 })
      const text = String(parseResult(result))
      expect(text).toContain("500")
    })
  })

  describe("swipe", () => {
    it("should perform swipe gesture", async () => {
      const result = await callTool("swipe", {
        x1: 100,
        y1: 500,
        x2: 100,
        y2: 200,
        duration: 300,
      })
      const text = String(parseResult(result))
      expect(text).toContain("Swiped")
    })
  })

  describe("long_press", () => {
    it("should long press at coordinates", async () => {
      const result = await callTool("long_press", { x: 500, y: 500, duration: 500 })
      const text = String(parseResult(result))
      expect(text).toContain("Long pressed")
      expect(text).toContain("500")
    })

    it("should hold longer than the device's long-press time without a duration", async () => {
      const setting = await callTool("shell_exec", {
        command: "settings get secure long_press_timeout 2>/dev/null",
      })
      expect(setting.isError, "shell_exec failed").toBeFalsy()
      const { output } = setting.structuredContent as { output: string }
      const timeout = Number(output.trim())
      const expectedHold = Number.isFinite(timeout) && timeout > 0 ? timeout + 100 : 600

      expectActionOk(await callTool("app_start", { packageName: "com.android.settings" }))
      const { message } = expectActionOk(await callTool("long_press", { x: 500, y: 500 }))
      expect(message).toContain(`for ${expectedHold}ms`)
    })
  })

  describe("drag_drop", () => {
    it("should perform a drag and drop gesture", async () => {
      expectActionOk(await callTool("app_start", { packageName: "com.android.settings" }))

      const result = await callTool("drag_drop", {
        startX: 100,
        startY: 500,
        endX: 100,
        endY: 200,
        duration: 300,
      })
      const text = String(parseResult(result))
      expect(text).toContain("Dragged")
    })
  })

  describe("input_text", () => {
    it("should type text into the focused field", async () => {
      // Go HOME first so the launcher holds focus and the text cannot land in
      // some real app's text field left focused by an earlier test. This is a
      // round-trip smoke test of the tool only: it deliberately does not assert
      // that the keystrokes reached the device, since there is no text field to
      // read them back from.
      await callTool("key_event", { keycode: "HOME" })

      const result = await callTool("input_text", { text: "scrcpy-mcp-test" })
      const text = String(parseResult(result))
      expect(text).toContain("Typed:")
      expect(text).toContain("scrcpy-mcp-test")
    })

    it("should enter long accented text with a session", async () => {
      const sdk = await callTool("shell_exec", { command: "getprop ro.build.version.sdk" })
      expect(sdk.isError, "shell_exec failed").toBeFalsy()
      const sdkLevel = Number((sdk.structuredContent as { output: string }).output.trim())
      expect(sdkLevel, "could not read ro.build.version.sdk").toBeGreaterThan(0)

      // With the launcher in focus, as above, the paste lands nowhere.
      await callTool("key_event", { keycode: "HOME" })
      const session = parseResult(await callTool("start_session")) as {
        status: string
        message?: string
      }
      expect(session.status, `start_session failed: ${session.message}`).toBe("connected")

      try {
        const text = "áéíóú ñ ".repeat(10)
        const result = await callTool("input_text", { text })
        const { message } = expectActionOk(result)
        expect(result.structuredContent).toMatchObject({ source: "scrcpy" })
        // Android older than 7 cannot paste, so the text is typed there.
        expect(message).toMatch(
          sdkLevel >= 24 ? /^Pasted\b.*replaced the device clipboard/ : /^Typed:/
        )
      } finally {
        await callTool("stop_session")
      }
    }, 30000)
  })

  describe("scroll", () => {
    it("should scroll at coordinates", async () => {
      const result = await callTool("scroll", { x: 500, y: 500, dx: 0, dy: -1 })
      const text = String(parseResult(result))
      expect(text).toContain("Scrolled")
    })
  })
})
