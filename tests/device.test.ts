import { describe, it, expect } from "vitest"
import { pickWifiIp, adbConnectSucceeded, connectWifiMessage } from "../src/tools/device.js"

// `ip -4 -o addr` as a Galaxy A04e (Android 14) prints it, addresses changed.
const phoneOnWifi = `1: lo    inet 127.0.0.1/8 scope host lo\\       valid_lft forever preferred_lft forever
35: wlan0    inet 192.168.1.23/24 brd 192.168.1.255 scope global wlan0\\       valid_lft forever preferred_lft forever`

// A phone that keeps mobile data up next to Wi-Fi, mobile data listed first.
const phoneWithMobileData = `1: lo    inet 127.0.0.1/8 scope host lo\\       valid_lft forever preferred_lft forever
12: rmnet_data0    inet 10.120.4.7/30 scope global rmnet_data0\\       valid_lft forever preferred_lft forever
35: wlan0    inet 192.168.1.23/24 brd 192.168.1.255 scope global wlan0\\       valid_lft forever preferred_lft forever`

describe("pickWifiIp", () => {
  it("returns the wlan address", () => {
    expect(pickWifiIp(phoneOnWifi)).toBe("192.168.1.23")
  })

  it("prefers wlan over a mobile data interface listed before it", () => {
    expect(pickWifiIp(phoneWithMobileData)).toBe("192.168.1.23")
  })

  it("falls back to another local interface, such as an emulator's eth0", () => {
    const emulator = `1: lo    inet 127.0.0.1/8 scope host lo
7: eth0    inet 10.0.2.15/24 brd 10.0.2.255 scope global eth0`
    expect(pickWifiIp(emulator)).toBe("10.0.2.15")
  })

  it("returns null with only loopback and mobile data", () => {
    const mobileOnly = `1: lo    inet 127.0.0.1/8 scope host lo
12: rmnet_data0    inet 10.120.4.7/30 scope global rmnet_data0
14: ccmni1    inet 10.33.8.2/8 scope global ccmni1`
    expect(pickWifiIp(mobileOnly)).toBeNull()
  })

  it("returns null for empty output", () => {
    expect(pickWifiIp("")).toBeNull()
  })
})

describe("adbConnectSucceeded", () => {
  it("accepts a new and an existing connection", () => {
    expect(adbConnectSucceeded("connected to 192.168.1.23:5555")).toBe(true)
    expect(adbConnectSucceeded("already connected to 192.168.1.23:5555")).toBe(true)
  })

  it("rejects the failures adb connect reports with exit code 0", () => {
    expect(adbConnectSucceeded("failed to connect to '192.168.1.23:5555': Connection refused")).toBe(false)
    expect(adbConnectSucceeded("cannot connect to 192.168.1.23:5555: Connection refused (111)")).toBe(false)
    expect(adbConnectSucceeded("")).toBe(false)
  })
})

describe("connectWifiMessage", () => {
  it("says the cable can come out, which serial to use, and what device_list then shows", () => {
    const message = connectWifiMessage("192.168.1.23:5555", "R83W50SCEDM", false)
    expect(message).toMatch(/^Connected to 192\.168\.1\.23:5555 over Wi-Fi\./)
    expect(message).toContain("safe to unplug the USB cable")
    expect(message).toContain('use it as serial from now on')
    expect(message).toContain('"192.168.1.23:5555"')
    expect(message).toContain('the USB serial "R83W50SCEDM" disappears from device_list')
    expect(message).not.toContain("scrcpy session")
  })

  it("adds how to restart a session that was stopped for the switch", () => {
    const message = connectWifiMessage("192.168.1.23:5555", "R83W50SCEDM", true)
    expect(message).toContain("safe to unplug the USB cable")
    expect(message).toContain('start a new one with serial "192.168.1.23:5555"')
  })
})
