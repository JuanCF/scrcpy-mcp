import { describe, it, expect } from "vitest"
import { DEFAULT_MAX_OUTPUT_CHARS, limitOutput, splitExitStatus, withExitStatus } from "../src/tools/shell.js"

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
