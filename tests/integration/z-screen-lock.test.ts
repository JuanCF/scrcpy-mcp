import { describe, it, expect, beforeAll, afterAll } from "vitest"
import {
  connectClient,
  disconnectClient,
  callTool,
  expectActionOk,
  parseResult,
  stopSessionOrFail,
} from "./mcp-client.js"

async function shell(command: string): Promise<string> {
  const result = await callTool("shell_exec", { command })
  expect(result.isError, `shell_exec failed: ${command}`).toBeFalsy()
  const { output, exitCode } = result.structuredContent as { output: string; exitCode: number | null }
  expect(exitCode, `${command} exited with ${exitCode}: ${output}`).toBe(0)
  return output
}

async function waitForWakefulness(awake: boolean): Promise<void> {
  const deadline = Date.now() + 10000
  for (;;) {
    const power = await shell("dumpsys power | grep mWakefulness=")
    if (power.includes("mWakefulness=Awake") === awake) return
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for the device to be ${awake ? "awake" : "asleep"}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

// Turning the screen off locks most devices, which would break every later
// file. Do NOT rely on the filename to defer this: Vitest's BaseSequencer
// orders files by previous failure, then duration, then size — never by name —
// so this file can run first. It restores the screen itself instead, which
// makes the ordering irrelevant.
describe("Screen Lock Tool Integration", () => {
  beforeAll(async () => {
    await connectClient()
  }, 30000)

  afterAll(async () => {
    // screen_on alone wakes the display but leaves the keyguard up, so try to
    // dismiss it too. On a device with a PIN/pattern/password this cannot
    // succeed — `wm dismiss-keyguard` still exits 0 — and the device stays
    // locked for the rest of the run. Every other file's beforeAll wakes the
    // screen and its tools work behind the lock, so that is not fatal.
    try {
      await callTool("screen_on")
      await callTool("shell_exec", { command: "wm dismiss-keyguard" })
    } catch {
      // ignore
    }
    await disconnectClient()
  }, 30000)

  describe("screen_off", () => {
    it("should turn screen off", async () => {
      const result = await callTool("screen_off")
      expect(expectActionOk(result).message).toContain("off")
    })
  })

  describe("screen_on", () => {
    it("wakes a sleeping device through an active session", async () => {
      try {
        const session = parseResult(await callTool("start_session")) as {
          status?: string
          message?: string
        }
        expect(session.status, session.message).toBe("connected")

        await shell("input keyevent KEYCODE_SLEEP")
        await waitForWakefulness(false)

        expectActionOk(await callTool("screen_on"))
        await waitForWakefulness(true)
      } finally {
        await stopSessionOrFail()
      }
    })
  })
})
