import { describe, it, expect, vi, afterEach } from "vitest"
import {
  busyFrameGap,
  changesScreen,
  noteInput,
  recordFrameTiming,
  serializeGetClipboard,
  serializeInjectKeycode,
  serializeRotateDevice,
  serializeSetClipboard,
  settleDelay,
  waitForFrameSizeChange,
  waitForScreenToSettle,
} from "../src/utils/scrcpy.js"

interface FrameState {
  lastInputAt?: number
  lastFrameAt?: number
  lastBusyFrameAt?: number
  awaitingFrame?: boolean
}

describe("changesScreen", () => {
  it("counts input and rotation messages", () => {
    expect(changesScreen(serializeInjectKeycode(0, 4))).toBe(true)
    expect(changesScreen(serializeRotateDevice())).toBe(true)
  })

  it("leaves out clipboard reads and writes that do not paste", () => {
    expect(changesScreen(serializeGetClipboard())).toBe(false)
    expect(changesScreen(serializeSetClipboard(1n, "hello"))).toBe(false)
  })

  it("counts a clipboard write that pastes into the focused field", () => {
    expect(changesScreen(serializeSetClipboard(1n, "hello", true))).toBe(true)
  })
})

describe("recordFrameTiming", () => {
  it("marks a frame that arrives close behind another as busy", () => {
    const session: { lastFrameAt?: number; lastBusyFrameAt?: number } = {}
    recordFrameTiming(session, 1000)
    expect(session).toEqual({ lastFrameAt: 1000 })
    recordFrameTiming(session, 1033)
    expect(session).toEqual({ lastFrameAt: 1033, lastBusyFrameAt: 1033 })
    // An app starting on a slow phone draws about every 66 ms.
    recordFrameTiming(session, 1099)
    expect(session.lastBusyFrameAt).toBe(1099)
  })

  it("marks the first frame after an input as busy, however late it arrives", () => {
    const session: FrameState = { lastFrameAt: 900 }
    noteInput(session, 1000)
    recordFrameTiming(session, 1606)
    expect(session.lastBusyFrameAt).toBe(1606)
    // Later refinement frames are not.
    recordFrameTiming(session, 1706)
    expect(session.lastBusyFrameAt).toBe(1606)
  })

  it("tells a frame just before an input from one just after it in the same millisecond", () => {
    // Before: the frame does not count as the input's first frame.
    const before: FrameState = {}
    recordFrameTiming(before, 1000)
    noteInput(before, 1000)
    expect(before.awaitingFrame).toBe(true)
    // Still waiting for a frame, up to 2 s after the input.
    expect(settleDelay({ ...before, videoAvailable: true }, 1600)).toBe(1400)
    // After: it does.
    const after: FrameState = {}
    noteInput(after, 1000)
    recordFrameTiming(after, 1000)
    expect(after.awaitingFrame).toBe(false)
    expect(settleDelay({ ...after, videoAvailable: true }, 1600)).toBe(0)
  })

  it("does not mark the encoder's slow refinement frames as busy", () => {
    const session: { lastFrameAt?: number; lastBusyFrameAt?: number } = {}
    for (const at of [1000, 1100, 1200, 1300]) recordFrameTiming(session, at)
    expect(session.lastFrameAt).toBe(1300)
    expect(session.lastBusyFrameAt).toBeUndefined()
  })
})

describe("busyFrameGap", () => {
  it("keeps the default for the usual frame rates", () => {
    expect(busyFrameGap()).toBe(80)
    expect(busyFrameGap(30)).toBe(80)
    expect(busyFrameGap(60)).toBe(80)
  })

  it("widens for a low max_fps so an animation still counts as busy", () => {
    expect(busyFrameGap(5)).toBe(300)
    const session: { lastFrameAt?: number; lastBusyFrameAt?: number } = {}
    for (const at of [1000, 1200, 1400]) recordFrameTiming(session, at, busyFrameGap(5))
    expect(session.lastBusyFrameAt).toBe(1400)
  })
})

describe("settleDelay", () => {
  it("does not wait when nothing was sent", () => {
    expect(settleDelay({}, 5000)).toBe(0)
  })

  it("waits for the first redraw after an input that changes nothing", () => {
    expect(settleDelay({ lastInputAt: 1000 }, 1010)).toBe(590)
    expect(settleDelay({ lastInputAt: 1000 }, 1600)).toBe(0)
  })

  it("waits until the screen has been quiet since the last busy frame", () => {
    // A tap at 1000 whose animation draws frames until 1880 (as BACK did on a Galaxy A04e).
    const session = { lastInputAt: 1000, lastBusyFrameAt: 1880 }
    expect(settleDelay(session, 1900)).toBe(580)
    expect(settleDelay(session, 2480)).toBe(0)
  })

  it("keeps waiting through the pause between a row's press feedback and its page change", () => {
    // Press feedback until 1561, then nothing busy for 340 ms before the page slides in.
    const session = { lastInputAt: 1000, lastBusyFrameAt: 1561 }
    expect(settleDelay(session, 1900)).toBe(261)
  })

  it("keeps waiting through the pause before dark mode turns the screen dark", () => {
    // Galaxy A04e, tapping "Dark": press feedback until 1564, then only the
    // encoder's refinement frames until the theme change starts at 2001.
    const session = { lastInputAt: 1000, lastBusyFrameAt: 1564, lastFrameAt: 1973, videoAvailable: true }
    expect(settleDelay(session, 1973)).toBeGreaterThan(0)
  })

  it("ignores busy frames from before the input", () => {
    expect(settleDelay({ lastInputAt: 1000, lastBusyFrameAt: 990 }, 1010)).toBe(590)
  })

  it("stops waiting 2 s after the input for a screen that never settles", () => {
    const session = { lastInputAt: 1000, lastBusyFrameAt: 2990 }
    expect(settleDelay(session, 2995)).toBe(5)
    expect(settleDelay(session, 3000)).toBe(0)
  })

  it("does not wait long after the input", () => {
    expect(settleDelay({ lastInputAt: 1000, lastBusyFrameAt: 1200 }, 60_000)).toBe(0)
  })

  it("with video, waits for a frame since the input, up to 2 s", () => {
    // Over Wi-Fi the first frame after HOME took 606 ms to arrive.
    const session = { lastInputAt: 1000, awaitingFrame: true, videoAvailable: true }
    expect(settleDelay(session, 1400)).toBe(1600)
    expect(settleDelay(session, 2999)).toBe(1)
    expect(settleDelay(session, 3000)).toBe(0)
  })

  it("with video, waits the quiet time after a late first frame", () => {
    const session: FrameState & { videoAvailable: boolean } = { lastFrameAt: 990, videoAvailable: true }
    noteInput(session, 1000)
    recordFrameTiming(session, 1606)
    expect(settleDelay(session, 1606)).toBe(600)
    expect(settleDelay(session, 2206)).toBe(0)
  })

  it("without video, does not wait for frames that will never come", () => {
    const session = { lastInputAt: 1000, awaitingFrame: true, videoAvailable: false }
    expect(settleDelay(session, 1010)).toBe(590)
    expect(settleDelay(session, 1600)).toBe(0)
  })
})

describe("waitForScreenToSettle", () => {
  it("returns at once for a device without a session", async () => {
    expect(await waitForScreenToSettle("no-such-device")).toBeLessThan(50)
  })
})

describe("waitForFrameSizeChange", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("gives up with null when the frames do not change size in time", async () => {
    vi.useFakeTimers()
    const changed = waitForFrameSizeChange("no-such-device", 3000)
    await vi.advanceTimersByTimeAsync(3000)
    expect(await changed).toBeNull()
  })
})
