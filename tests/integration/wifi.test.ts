import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { execAdb, waitForAdbdRestart } from "../../src/utils/adb.js"
import { connectClient, disconnectClient, callTool, parseResult } from "./mcp-client.js"

const runWifiTests = process.env.TEST_WIFI === "1"

/**
 * Whether adbd on the device listens on TCP, as `adb tcpip` makes it. adbd
 * listens only on a positive port: unset, 0 and -1 all mean USB only.
 */
async function adbdOnTcp(serial: string): Promise<boolean> {
  const { stdout } = await execAdb(["-s", serial, "shell", "getprop service.adb.tcp.port"])
  return Number.parseInt(stdout.trim(), 10) > 0
}

describe.skipIf(!runWifiTests)("Wi-Fi ADB Tools Integration", () => {
  let deviceSerial: string | null = null
  let wifiAddress: string | null = null
  let onTcpBefore = false

  beforeAll(async () => {
    await connectClient()
    const result = await callTool("device_list")
    const parsed = parseResult(result) as {
      devices: Array<{ serial: string }>
    }
    deviceSerial = parsed.devices[0]?.serial ?? null
    if (deviceSerial) onTcpBefore = await adbdOnTcp(deviceSerial)
  }, 30000)

  afterAll(async () => {
    if (wifiAddress) {
      try {
        await callTool("disconnect_wifi", { address: wifiAddress })
      } catch {
        // ignore
      }
    }
    // disconnect_wifi only drops the host-side TCP connection; connect_wifi ran
    // `adb tcpip`, which leaves adbd on the device listening indefinitely, so
    // put it back on USB-only transport. Gated on the test having made that
    // switch, which connect_wifi can do and still fail: `adb usb` restarts
    // adbd, and on some devices it returns unauthorized until someone accepts
    // the USB-debugging dialog on the phone. That is an acceptable cost to undo
    // a transport switch we caused, but not one to pay on every run of the
    // suite, nor for a device that listened on TCP before the test.
    let switchedToTcp = false
    if (deviceSerial && !onTcpBefore) {
      switchedToTcp = await adbdOnTcp(deviceSerial).catch(() => false)
    }
    if (switchedToTcp && deviceSerial) {
      try {
        await execAdb(["-s", deviceSerial, "usb"])
        // Without this, the global teardown that runs next can find no device
        // and fail to restore the screen timeout.
        await waitForAdbdRestart(deviceSerial)
      } catch {
        // ignore
      }
    }
    await disconnectClient()
  }, 60000)

  it("should connect to and disconnect from the device over Wi-Fi", async () => {
    expect(deviceSerial).toBeTruthy()

    // A running session is what made the switch fail before: adbd restarts and
    // cuts it off. connect_wifi now stops it first and says so.
    const session = parseResult(await callTool("start_session", { serial: deviceSerial! })) as {
      status: string
      message?: string
    }
    expect(session.status, `start_session failed: ${session.message}`).toBe("connected")

    const connectResult = await callTool("connect_wifi", {
      serial: deviceSerial!,
      port: 5555,
    })
    expect(connectResult.isError, `connect_wifi failed: ${JSON.stringify(connectResult.content)}`).toBeFalsy()
    const connected = connectResult.structuredContent as {
      success: boolean
      address?: string
      sessionStopped?: boolean
      message: string
    }
    expect(connected.success).toBe(true)
    expect(connected.message).toContain("Connected to")
    expect(connected.address).toMatch(/^\d+\.\d+\.\d+\.\d+:5555$/)
    expect(connected.sessionStopped).toBe(true)
    wifiAddress = connected.address!

    // USB is back by the time connect_wifi returns: the dry run that found
    // this saw device_list come back empty right after the switch.
    const listed = parseResult(await callTool("device_list")) as {
      devices: Array<{ serial: string; state: string }>
    }
    expect(listed.devices).toContainEqual(expect.objectContaining({ serial: deviceSerial, state: "device" }))

    // The device answers on the new address.
    const model = await callTool("shell_exec", {
      serial: wifiAddress,
      command: "getprop ro.product.model",
    })
    expect(model.isError, `shell_exec over Wi-Fi failed: ${JSON.stringify(model.content)}`).toBeFalsy()
    expect((model.structuredContent as { output: string }).output.trim()).not.toBe("")

    const disconnectResult = await callTool("disconnect_wifi", { address: wifiAddress })
    const disconnectMessage = String(parseResult(disconnectResult))
    expect(disconnectResult.isError || disconnectMessage.toLowerCase().includes("failed")).toBe(false)
    expect(disconnectMessage).toContain("Disconnected")
  }, 60000)
})
