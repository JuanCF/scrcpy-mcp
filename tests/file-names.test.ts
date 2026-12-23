import { describe, expect, it } from "vitest"
import { serialForFileName } from "../src/utils/file-names.js"

describe("serialForFileName", () => {
  it.each([
    ["USB", "R5CT1234ABC", "R5CT1234ABC"],
    ["emulator", "emulator-5554", "emulator-5554"],
    ["IPv4", "192.168.1.5:5555", "192.168.1.5_5555"],
    ["IPv6 with a zone", "[fe80::1%wlan0]:5555", "_fe80__1_wlan0__5555"],
    [
      "mDNS",
      "adb-R5CT1234ABC-a1b2c3._adb-tls-connect._tcp",
      "adb-R5CT1234ABC-a1b2c3._adb-tls-connect._tcp",
    ],
  ])("gives a plain name for the %s serial", (_kind, serial, expected) => {
    expect(serialForFileName(serial)).toBe(expected)
  })
})
