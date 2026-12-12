import { describe, it, expect } from "vitest"
import { inputTextCommand, resolveKeycode, scrollWheelAmounts, scrollSwipeEnd } from "../src/tools/input.js"
import { serializeInjectScrollEvent } from "../src/utils/scrcpy.js"

// The scroll tool documents positive dy as "down" (reveal the content below)
// and positive dx as "right". Both paths used to scroll the other way
// vertically: Android's AXIS_VSCROLL is positive for scrolling up, and the ADB
// swipe moved the finger in the scroll's direction, which drags the content
// the opposite way.

describe("scrollWheelAmounts", () => {
  it("turns a downward scroll into a negative vertical wheel step", () => {
    expect(scrollWheelAmounts(0, 1)).toEqual({ hScroll: 0, vScroll: -16 })
  })

  it("turns an upward scroll into a positive vertical wheel step", () => {
    expect(scrollWheelAmounts(0, -1)).toEqual({ hScroll: 0, vScroll: 16 })
  })

  it("keeps the horizontal sign: AXIS_HSCROLL is positive to the right", () => {
    expect(scrollWheelAmounts(1, 0)).toEqual({ hScroll: 16, vScroll: 0 })
    expect(scrollWheelAmounts(-0.5, 0)).toEqual({ hScroll: -8, vScroll: 0 })
  })

  it("reaches the device as AXIS_VSCROLL -1.0 for a full downward step", () => {
    const { hScroll, vScroll } = scrollWheelAmounts(0, 1)
    const buf = serializeInjectScrollEvent(0, 0, 720, 1600, hScroll, vScroll)
    expect(buf.readInt16BE(15)).toBe(-0x8000)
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
