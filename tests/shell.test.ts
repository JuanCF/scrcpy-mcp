import { beforeEach, describe, it, expect, vi } from "vitest"
import { z } from "zod"

const { execAdb } = vi.hoisted(() => ({ execAdb: vi.fn() }))
vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  execAdb,
  resolveSerial: async (serial?: string) => serial ?? "FAKE",
}))

import { AdbError } from "../src/utils/adb.js"
import {
  DEFAULT_MAX_OUTPUT_CHARS, limitOutput, registerShellTools, splitExitStatus, withExitStatus,
} from "../src/tools/shell.js"

const lines = (n: number): string =>
  Array.from({ length: n }, (_, i) => `12-12 13:50:${String(i % 60).padStart(2, "0")} line ${i}`).join("\n")

describe("limitOutput", () => {
  it("leaves output within the limit untouched", () => {
    expect(limitOutput("short\noutput", 100)).toEqual({ text: "short\noutput", truncated: false })
  })

  it("keeps the end, cut at a line break, after a note", () => {
    const output = lines(1000)
    const { text, truncated } = limitOutput(output, 500)
    const [note, first, ...rest] = text.split("\n")

    expect(truncated).toBe(true)
    expect(note).toMatch(/^\[output truncated: last \d+ of \d+ characters shown\./)
    expect(note).toContain(`of ${output.length} characters`)
    expect(output.split("\n")).toContain(first)
    expect(rest.at(-1)).toBe("12-12 13:50:39 line 999")
    expect(text.length).toBeLessThanOrEqual(500 + note.length + 1)
  })

  it("has no limit at 0", () => {
    const output = lines(5000)
    expect(limitOutput(output, 0)).toEqual({ text: output, truncated: false })
  })

  it("keeps a single line longer than the limit, cut from its start", () => {
    const { text, truncated } = limitOutput("x".repeat(2000), 100)
    expect(truncated).toBe(true)
    expect(text.split("\n")[1]).toBe("x".repeat(100))
  })

  it("defaults to about 2000 tokens", () => {
    expect(DEFAULT_MAX_OUTPUT_CHARS).toBe(8000)
  })
})

describe("withExitStatus", () => {
  it("runs the command in a child shell, then prints its framed status", () => {
    expect(withExitStatus("logcat -d | grep FATAL # newest")).toBe(
      "sh -c 'logcat -d | grep FATAL # newest'\nprintf '\\n__scrcpy_mcp_exit_status=%s;__scrcpy_mcp_exit_status_end' \"$?\""
    )
  })

  it("quotes single quotes in the command", () => {
    expect(withExitStatus("printf '%s' 'a b'")).toContain(
      String.raw`sh -c 'printf '\''%s'\'' '\''a b'\'''`
    )
  })
})

describe("splitExitStatus", () => {
  it("separates the output from the status record", () => {
    expect(splitExitStatus("line 1\nline 2\n\n__scrcpy_mcp_exit_status=1;__scrcpy_mcp_exit_status_end")).toEqual({ output: "line 1\nline 2", exitCode: 1 })
  })

  it("reads a status after empty output", () => {
    expect(splitExitStatus("\n__scrcpy_mcp_exit_status=0;__scrcpy_mcp_exit_status_end")).toEqual({ output: "", exitCode: 0 })
  })

  it("takes the last complete record, so output that mentions the marker is kept", () => {
    const stdout = "echo \n__scrcpy_mcp_exit_status=7 printed\n\n__scrcpy_mcp_exit_status=0;__scrcpy_mcp_exit_status_end"
    expect(splitExitStatus(stdout)).toEqual({ output: "echo \n__scrcpy_mcp_exit_status=7 printed", exitCode: 0 })
  })

  it("preserves asynchronous output after the status record", () => {
    const stdout = "before\n__scrcpy_mcp_exit_status=0;__scrcpy_mcp_exit_status_end\nafter\n"
    expect(splitExitStatus(stdout)).toEqual({ output: "before\nafter", exitCode: 0 })
  })

  it("keeps an unterminated marker as output", () => {
    expect(splitExitStatus("before\n__scrcpy_mcp_exit_status=2")).toEqual({ output: "before\n__scrcpy_mcp_exit_status=2", exitCode: null })
  })

  it("returns a null status when the record is missing", () => {
    expect(splitExitStatus("no marker here\n")).toEqual({ output: "no marker here", exitCode: null })
  })
})

describe("shell_exec", () => {
  interface Result {
    content: Array<{ text: string }>
    isError?: boolean
    structuredContent?: Record<string, unknown>
  }
  let schema!: z.ZodObject
  let handler!: (args: Record<string, unknown>) => Promise<Result>
  registerShellTools({
    registerTool: (_name: string, config: { inputSchema: z.ZodRawShape }, fn: typeof handler) => {
      schema = z.object(config.inputSchema)
      handler = fn
    },
  } as never)
  const run = (args: Record<string, unknown>) => handler(schema.parse(args))
  const status = (code: number) =>
    `\n__scrcpy_mcp_exit_status=${code};__scrcpy_mcp_exit_status_end`
  const failWith = (stdout: string, stderr: string, timedOut: boolean) =>
    execAdb.mockRejectedValue(new AdbError("ADB command failed: adb -s FAKE shell", {
      stdout, stderr, timedOut, exitCode: timedOut ? null : 1,
    }))

  beforeEach(() => { execAdb.mockReset() })

  it("passes the limit to adb in milliseconds, 30 s without one", async () => {
    execAdb.mockResolvedValue({ stdout: `ok\n${status(0)}`, stderr: "" })
    const result = await run({ command: "true" })
    expect(execAdb.mock.calls[0][1]).toBe(30000)
    expect(result.structuredContent).toEqual({
      output: "ok", exitCode: 0, timedOut: false, truncated: false,
    })
    await run({ command: "true", timeout: 60 })
    expect(execAdb.mock.calls[1][1]).toBe(60000)
  })

  it("accepts whole seconds from 1 to 600", () => {
    for (const timeout of [1, 600]) {
      expect(schema.parse({ command: "true", timeout })).toMatchObject({ timeout })
    }
    for (const timeout of [0, 601, 1.5]) {
      expect(schema.safeParse({ command: "true", timeout }).success).toBe(false)
    }
  })

  it("returns the output so far of a command that timed out", async () => {
    failWith("first\n", "problem\n", true)
    const result = await run({ command: "echo first; sleep 30", timeout: 2 })
    expect(result.isError).toBeFalsy()
    expect(result.content[0].text).toBe(
      "[timed out after 2 s; the command may still be running on the device]\nfirst\nproblem"
    )
    expect(result.structuredContent).toEqual({
      output: "first\nproblem", exitCode: null, timedOut: true, truncated: false,
    })
  })

  it("says that a command that printed nothing timed out", async () => {
    failWith("", "", true)
    const result = await run({ command: "sleep 60" })
    expect(result.isError).toBeFalsy()
    expect(result.content[0].text).toContain("[timed out after 30 s;")
    expect(result.structuredContent).toMatchObject({ output: "", exitCode: null, timedOut: true })
  })

  it("gives no exit status when a background process kept adb open until the limit", async () => {
    failWith(`hi\n${status(3)}`, "", true)
    const result = await run({ command: "echo hi; sleep 15 & exit 3", timeout: 4 })
    expect(result.content[0].text).toBe(
      "[timed out after 4 s; the command may still be running on the device]\nhi"
    )
    expect(result.structuredContent).toEqual({
      output: "hi", exitCode: null, timedOut: true, truncated: false,
    })
  })

  it("cuts long output of a command that timed out, but not the notice", async () => {
    failWith(lines(1000), "", true)
    const result = await run({ command: "logcat", maxOutputChars: 500 })
    const [notice, note] = result.content[0].text.split("\n")
    expect(notice).toMatch(/^\[timed out after 30 s/)
    expect(note).toMatch(/^\[output truncated/)
    expect(result.content[0].text).toContain("line 999")
    expect(result.structuredContent).toMatchObject({ timedOut: true, truncated: true })
  })

  it("does not mark a command that exits with status 1 as timed out", async () => {
    execAdb.mockResolvedValue({ stdout: `out\n${status(1)}`, stderr: "" })
    const result = await run({ command: "echo out; false" })
    expect(result.content[0].text).toBe("[exit status 1]\nout")
    expect(result.structuredContent).toMatchObject({ exitCode: 1, timedOut: false })
  })

  it("reports adb itself failing as an error, with its reason", async () => {
    failWith("partial\n", "adb: device 'FAKE' not found\n", false)
    const result = await run({ command: "true" })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain("adb: device 'FAKE' not found")
  })
})
