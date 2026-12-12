import { describe, it, expect } from "vitest"
import { DEFAULT_MAX_OUTPUT_CHARS, limitOutput } from "../src/tools/shell.js"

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
