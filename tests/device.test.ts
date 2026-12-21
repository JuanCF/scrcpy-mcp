import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from "vitest"
import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import type { ScrcpySession, ScrcpySessionOptions } from "../src/utils/scrcpy.js"

const mocks = vi.hoisted(() => ({
  execAdb: vi.fn(),
  execAdbShell: vi.fn(),
  resolveSerial: vi.fn(),
  waitForAdbdRestart: vi.fn(),
}))

vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  execAdb: mocks.execAdb,
  execAdbShell: mocks.execAdbShell,
  resolveSerial: mocks.resolveSerial,
  waitForAdbdRestart: mocks.waitForAdbdRestart,
}))

import {
  pickWifiIp,
  adbConnectSucceeded,
  connectWifiMessage,
  registerDeviceTools,
} from "../src/tools/device.js"

const {
  __setSessionLaunchForTests,
  __storeSessionForTests,
  closeSession,
  getSession,
  hasActiveSession,
  startSession,
} = await import("../src/utils/scrcpy.js")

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

interface ConnectWifiResult {
  structuredContent?: { success: boolean; sessionStopped?: boolean }
}
type ConnectWifiHandler = (args: Record<string, unknown>) => Promise<ConnectWifiResult>

const handlers = new Map<string, ConnectWifiHandler>()
registerDeviceTools({
  registerTool: (name: string, _config: unknown, fn: ConnectWifiHandler) => {
    handlers.set(name, fn)
  },
} as never)

describe("connect_wifi", () => {
  const serial = "usb-device"
  let dir: string
  const savedServerPath = process.env.SCRCPY_SERVER_PATH

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "scrcpy-mcp-wifi-"))
    const serverPath = path.join(dir, "scrcpy-server")
    fs.writeFileSync(serverPath, "")
    process.env.SCRCPY_SERVER_PATH = serverPath
  })

  beforeEach(() => {
    mocks.execAdb.mockReset()
    mocks.execAdb.mockImplementation(async (args: string[]) => {
      if (args[0] === "connect") {
        return { stdout: `connected to ${args[1]}`, stderr: "" }
      }
      if (args[2] === "get-state") return { stdout: "device\n", stderr: "" }
      return { stdout: "", stderr: "" }
    })
    mocks.execAdbShell.mockReset()
    mocks.execAdbShell.mockImplementation(async (_serial: string, command: string) =>
      command === "ip -4 -o addr" ? phoneOnWifi : ""
    )
    mocks.resolveSerial.mockReset()
    mocks.resolveSerial.mockImplementation(async (requested?: string) => requested ?? serial)
    mocks.waitForAdbdRestart.mockReset()
    mocks.waitForAdbdRestart.mockResolvedValue(undefined)
  })

  afterEach(async () => {
    __setSessionLaunchForTests(null)
    const session = getSession(serial)
    if (session) await closeSession(serial, session)
  })

  afterAll(() => {
    if (savedServerPath === undefined) delete process.env.SCRCPY_SERVER_PATH
    else process.env.SCRCPY_SERVER_PATH = savedServerPath
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it("reports a session that was still starting when it was called as stopped", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const controlSocket = { destroyed: false, destroy: vi.fn() }
    const session = {
      serial,
      scid: 1,
      port: null,
      controlSocket,
      videoSocket: null,
      audioSocket: null,
      videoProcess: null,
      options: {},
    } as unknown as ScrcpySession
    const launch = vi.fn(async (_serial: string, _options: ScrcpySessionOptions) => {
      await gate
      __storeSessionForTests(session)
      return session
    })
    __setSessionLaunchForTests(launch)

    const starting = startSession(serial)
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1))
    const connecting = handlers.get("connect_wifi")!({ serial, port: 5555 })
    await new Promise((resolve) => setTimeout(resolve, 20))
    release()

    await expect(starting).resolves.toBe(session)
    const result = await connecting
    expect(result.structuredContent?.success).toBe(true)
    expect(result.structuredContent?.sessionStopped).toBe(true)
    expect(hasActiveSession(serial)).toBe(false)
  })
})
