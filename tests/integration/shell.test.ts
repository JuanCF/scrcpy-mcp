import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { connectClient, disconnectClient, callTool, parseResult } from "./mcp-client.js"

describe("Shell and Version Tools Integration", () => {
  beforeAll(async () => {
    await connectClient()
  }, 30000)

  afterAll(async () => {
    await disconnectClient()
  })

  describe("shell_exec", () => {
    it("should execute a shell command and return output", async () => {
      const result = await callTool("shell_exec", {
        command: "echo 'scrcpy-mcp-shell-test'",
      })
      const output = String(parseResult(result))

      expect(output).toContain("scrcpy-mcp-shell-test")
    })

    it("should return a failing command's output with its exit status", async () => {
      const result = await callTool("shell_exec", {
        command: "echo printed-first; grep -q no-such-text /proc/version",
      })
      const data = result.structuredContent as { output: string; exitCode: number | null }

      expect(result.isError).toBeFalsy()
      expect(data.exitCode).toBe(1)
      expect(data.output).toContain("printed-first")
    })

    it("should return a status for command syntax errors", async () => {
      const result = await callTool("shell_exec", { command: "if" })
      const data = result.structuredContent as { exitCode: number | null }

      expect(result.isError).toBeFalsy()
      expect(data.exitCode).not.toBe(0)
      expect(data.exitCode).not.toBeNull()
    })

    it("should return the output so far of a command that times out", async () => {
      const result = await callTool("shell_exec", { command: "echo first; sleep 30", timeout: 2 })
      const data = result.structuredContent as {
        output: string; exitCode: number | null; timedOut: boolean
      }

      expect(result.isError).toBeFalsy()
      expect(data).toMatchObject({ output: "first", exitCode: null, timedOut: true })
    })

    it("should preserve quotes and an explicit exit status", async () => {
      const result = await callTool("shell_exec", {
        command: "printf '%s\\n' 'quoted output'; exit 7",
      })
      const data = result.structuredContent as { output: string; exitCode: number | null }

      expect(result.isError).toBeFalsy()
      expect(data.output).toBe("quoted output")
      expect(data.exitCode).toBe(7)
    })
  })

  describe("version", () => {
    it("should report the scrcpy version", async () => {
      const result = await callTool("version")
      const output = String(parseResult(result))

      expect(output).toContain("source:")
      expect(output.length).toBeGreaterThan(0)
    })
  })
})
