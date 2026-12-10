import { describe, it, expect } from "vitest"
import { screenrecordPattern } from "../src/tools/vision.js"

// screen_record_stop finds screenrecord on the device with `pgrep -f` and
// this pattern, then stops it with SIGINT. toybox matches it as an extended regex against the
// process's command line, which JavaScript's RegExp reads the same way.
const matches = (remotePath: string, cmdline: string): boolean =>
  new RegExp(screenrecordPattern(remotePath)).test(cmdline)

describe("screenrecordPattern", () => {
  it("matches the screenrecord process recording to the path", () => {
    expect(matches("/sdcard/screen_record.mp4", "screenrecord /sdcard/screen_record.mp4")).toBe(true)
  })

  it("matches it with a time limit and with a full binary path", () => {
    expect(matches("/sdcard/a.mp4", "screenrecord --time-limit 30 /sdcard/a.mp4")).toBe(true)
    expect(matches("/sdcard/a.mp4", "/system/bin/screenrecord /sdcard/a.mp4")).toBe(true)
  })

  it("does not match a recording to another path", () => {
    expect(matches("/sdcard/a.mp4", "screenrecord /sdcard/b.mp4")).toBe(false)
    expect(matches("/sdcard/a.mp4", "screenrecord /sdcard/a.mp4.bak")).toBe(false)
  })

  it("does not match the shell that runs pgrep with the pattern", () => {
    const pattern = screenrecordPattern("/sdcard/a.mp4")
    expect(matches("/sdcard/a.mp4", `/system/bin/sh -c p=$(pgrep -f '${pattern}')`)).toBe(false)
  })

  it("treats regex characters in the path literally", () => {
    expect(matches("/sdcard/a.mp4", "screenrecord /sdcard/aXmp4")).toBe(false)
    expect(matches("/sdcard/clip (1).mp4", "screenrecord /sdcard/clip (1).mp4")).toBe(true)
  })
})
