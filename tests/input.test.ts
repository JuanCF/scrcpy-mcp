import { describe, it, expect } from "vitest"
import { inputTextCommand, resolveKeycode, scrollWheelAmounts, scrollSwipeEnd } from "../src/tools/input.js"
import { scrollRange, serializeInjectScrollEvent } from "../src/utils/scrcpy.js"

// The scroll tool documents positive dy as "down" (reveal the content below)
// and positive dx as "right". Both paths used to scroll the other way
// vertically: Android's AXIS_VSCROLL is positive for scrolling up, and the ADB
// swipe moved the finger in the scroll's direction, which drags the content
// the opposite way.

describe("scrollWheelAmounts", () => {
  it("turns a downward scroll into a negative vertical wheel step", () => {
    expect(scrollWheelAmounts(0, 1)).toEqual({ hScroll: 0, vScroll: -1 })
  })

  it("turns an upward scroll into a positive vertical wheel step", () => {
    expect(scrollWheelAmounts(0, -1)).toEqual({ hScroll: 0, vScroll: 1 })
  })

  it("keeps the horizontal sign: AXIS_HSCROLL is positive to the right", () => {
    expect(scrollWheelAmounts(1, 0)).toEqual({ hScroll: 1, vScroll: 0 })
    expect(scrollWheelAmounts(-0.5, 0)).toEqual({ hScroll: -0.5, vScroll: 0 })
  })

  // What ControlMessageReader does with the value: since 3.3.1 it multiplies it
  // by 16, and before that it did not. dy=1 used to be sent as the largest value
  // either way, which the newer servers turned into 16 notches.
  function axisOnDevice(version: string, dx: number, dy: number): { h: number; v: number } {
    const { hScroll, vScroll } = scrollWheelAmounts(dx, dy)
    const buf = serializeInjectScrollEvent(0, 0, 720, 1600, hScroll, vScroll, scrollRange(version))
    const scale = ["3.3.1", "3.3.4", "4.0", "4.1", "5.1"].includes(version) ? 16 : 1
    const read = (at: number): number => {
      const value = buf.readInt16BE(at)
      return (value === 0x7fff ? 1 : value / 0x8000) * scale
    }
    return { h: read(13), v: read(15) }
  }

  it.each(["2.7", "3.2", "3.3", "3.3.1", "3.3.4", "4.0", "4.1", "5.1"])(
    "reaches a %s server as exactly one notch for a step of 1",
    (version) => {
      expect(axisOnDevice(version, 0, 1)).toEqual({ h: 0, v: -1 })
      expect(axisOnDevice(version, 0, -1)).toEqual({ h: 0, v: 1 })
      expect(axisOnDevice(version, 1, 0)).toEqual({ h: 1, v: 0 })
      expect(axisOnDevice(version, -0.5, 0)).toEqual({ h: -0.5, v: 0 })
    }
  )

  it("sends several notches at once, up to what the server can carry", () => {
    expect(axisOnDevice("3.3.4", 0, 5).v).toBe(-5)
    expect(axisOnDevice("3.3.4", 0, 500).v).toBe(-16)
    expect(axisOnDevice("3.3", 0, 5).v).toBe(-1)
  })
})

describe("scrollSwipeEnd", () => {
  it("drags the finger up to scroll down", () => {
    expect(scrollSwipeEnd(360, 1100, 0, 1, 100)).toEqual({ x: 360, y: 1000 })
  })

  it("drags the finger down to scroll up", () => {
    expect(scrollSwipeEnd(360, 1100, 0, -1, 100)).toEqual({ x: 360, y: 1200 })
  })

  it("drags the finger left to scroll right", () => {
    expect(scrollSwipeEnd(360, 700, 1, 0, 100)).toEqual({ x: 260, y: 700 })
  })

  it("stops at the screen's top and left edges", () => {
    expect(scrollSwipeEnd(50, 40, 1, 1, 100)).toEqual({ x: 0, y: 0 })
  })
})

describe("inputTextCommand", () => {
  it("single-quotes the text so the shell leaves punctuation alone", () => {
    expect(inputTextCommand("a(b)c!d?e&f*g;h|i<j>k[l]m{n}o$p`q\"r\\s")).toBe(
      "input text 'a(b)c!d?e&f*g;h|i<j>k[l]m{n}o$p`q\"r\\s'"
    )
  })

  it("closes and reopens the quotes around an apostrophe", () => {
    expect(inputTextCommand("it's")).toBe("input text 'it'\\''s'")
  })

  it("sends spaces as %s, which input text reads as a space", () => {
    expect(inputTextCommand("hello big world")).toBe("input text 'hello%sbig%sworld'")
  })
})

describe("resolveKeycode", () => {
  it("knows the cursor and editing keys", () => {
    expect(resolveKeycode("MOVE_END")).toBe(123)
    expect(resolveKeycode("MOVE_HOME")).toBe(122)
    expect(resolveKeycode("FORWARD_DEL")).toBe(112)
    expect(resolveKeycode("ESCAPE")).toBe(111)
  })

  it("accepts Android's KEYCODE_ prefix and any case", () => {
    expect(resolveKeycode("KEYCODE_MOVE_END")).toBe(123)
    expect(resolveKeycode("keycode_enter")).toBe(66)
    expect(resolveKeycode("back")).toBe(4)
  })

  it("passes numbers through, given as a number or a string", () => {
    expect(resolveKeycode(123)).toBe(123)
    expect(resolveKeycode("123")).toBe(123)
  })

  it("rejects an unknown name", () => {
    expect(() => resolveKeycode("NOT_A_KEY")).toThrow("Unknown keycode: NOT_A_KEY")
  })
})
