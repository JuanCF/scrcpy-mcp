import { McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"
import {
  getDevices,
  execAdbShell,
  resolveSerial,
  getScreenSize,
  getDeviceProperty,
  execAdb,
  waitForAdbdRestart,
} from "../utils/adb.js"
import {
  getSession,
  stopSession,
  hasActiveSession,
  keyEventViaScrcpy,
  sendControlMessage,
  serializeSetDisplayPower,
  serializeRotateDevice,
  serializeExpandNotificationPanel,
  serializeExpandSettingsPanel,
  serializeCollapsePanels,
  waitForFrameSizeChange,
} from "../utils/scrcpy.js"
import { KEYCODE_WAKEUP } from "../utils/constants.js"
import { stopMjpegServer } from "../utils/mjpeg.js"

// How long rotate_device waits for the frames to change orientation.
const ROTATE_WAIT_MS = 3000

const requireActiveSession = (
  serial: string,
  toolName: string
): { error: true; message: string } | null => {
  if (!hasActiveSession(serial)) {
    return {
      error: true,
      message: `${toolName} requires an active scrcpy session for device ${serial}. ` +
        `Start a session first with start_session.`,
    }
  }
  return null
}

// Shared output schema for device action tools: a simple success + message result.
const actionOutputSchema = {
  success: z.boolean().describe("Whether the action succeeded"),
  message: z.string().describe("Human-readable description of the result"),
}

function actionOk(message: string, extra: Record<string, unknown> = {}) {
  return {
    content: [{ type: "text" as const, text: message }],
    structuredContent: { success: true, message, ...extra },
  }
}

function toolError(message: string, extra: Record<string, unknown> = {}) {
  return {
    content: [{
      type: "text" as const,
      text: JSON.stringify({ error: true, message, ...extra }),
    }],
    isError: true as const,
  }
}

// Interfaces that carry mobile data rather than a local network.
const MOBILE_DATA_INTERFACE = /^(rmnet|rev_rmnet|ccmni|v4-|pdp|seth_|ppp)/

/**
 * The address to reach the device on over Wi-Fi, from `ip -4 -o addr`: the
 * first wlan interface's, or else the first one that is neither loopback nor
 * mobile data (an emulator's eth0, say). Null when there is none.
 */
export function pickWifiIp(ipAddrOutput: string): string | null {
  const addresses = [...ipAddrOutput.matchAll(/^\d+:\s+(\S+)\s+inet\s+(\d+\.\d+\.\d+\.\d+)\//gm)]
    .map((match) => ({ iface: match[1], ip: match[2] }))
  const wifi = addresses.find((address) => /^wlan\d*$/.test(address.iface))
  if (wifi) return wifi.ip
  const other = addresses.find(
    (address) => address.iface !== "lo" && !MOBILE_DATA_INTERFACE.test(address.iface)
  )
  return other?.ip ?? null
}

/**
 * Whether `adb connect` connected. It exits 0 whether or not it did, and says
 * "failed to connect" or "cannot connect" when it did not.
 */
export function adbConnectSucceeded(output: string): boolean {
  return /^(already )?connected to /m.test(output)
}

/**
 * What connect_wifi tells the agent once the device is reachable over Wi-Fi:
 * that the cable can come out now (the wireless connection is already up),
 * which serial to use, and what device_list shows once it is unplugged.
 * Exported for tests.
 */
export function connectWifiMessage(
  address: string,
  usbSerial: string,
  sessionStopped: boolean
): string {
  return `Connected to ${address} over Wi-Fi. It is now safe to unplug the USB cable: ` +
    `the device stays reachable at "${address}", so use it as serial from now on. ` +
    `Once unplugged, the USB serial "${usbSerial}" disappears from device_list.` +
    (sessionStopped
      ? ` The scrcpy session was stopped to make the switch; start a new one with serial "${address}".`
      : "")
}

// `adb tcpip` restarts adbd, which takes a few seconds to listen on the port.
const WIFI_CONNECT_TIMEOUT_MS = 15000
const WIFI_CONNECT_RETRY_MS = 1000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Connect to address until the device is ready on it, or the time runs out. */
async function connectOverWifi(address: string): Promise<void> {
  const deadline = Date.now() + WIFI_CONNECT_TIMEOUT_MS
  let last: string
  for (;;) {
    try {
      const { stdout, stderr } = await execAdb(["connect", address], 5000)
      last = (stdout + stderr).trim()
      if (adbConnectSucceeded(last)) {
        const { stdout: state } = await execAdb(["-s", address, "get-state"], 5000)
        if (state.trim() === "device") return
        last = `${address} is ${state.trim()}`
      }
    } catch (error) {
      last = (error as Error).message
    }
    if (Date.now() >= deadline) {
      throw new Error(`could not connect to ${address} within ${WIFI_CONNECT_TIMEOUT_MS / 1000} s: ${last}`)
    }
    await sleep(WIFI_CONNECT_RETRY_MS)
  }
}

export function registerDeviceTools(server: McpServer) {
  server.registerTool(
    "device_list",
    {
      description: "List all connected Android devices with their serial numbers, state, and model",
      inputSchema: {},
      outputSchema: {
        count: z.number().int().describe("Number of connected devices"),
        devices: z.array(
          z.object({
            serial: z.string().describe("Device serial number"),
            state: z.string().describe("Connection state (device, unauthorized, offline, ...)"),
            model: z.string().optional().describe("Device model"),
            product: z.string().optional().describe("Product name"),
            transportId: z.string().optional().describe("ADB transport id"),
          })
        ).describe("Connected devices"),
      },
      annotations: {
        title: "List Devices",
        readOnlyHint: true,
        openWorldHint: true,
      },
    },
    async () => {
      const devices = await getDevices();
      const structured = { count: devices.length, devices };
      return {
        content: [{ type: "text" as const, text: JSON.stringify(structured) }],
        structuredContent: structured,
      };
    }
  );

  server.registerTool(
    "device_info",
    {
      description: "Get detailed info about a device: model, Android version, screen size, SDK level, battery level",
      inputSchema: {
        serial: z
          .string()
          .optional()
          .describe("Device serial number. If omitted, uses the only connected device."),
      },
      outputSchema: {
        serial: z.string().describe("Resolved device serial"),
        model: z.string().nullable().describe("Device model"),
        brand: z.string().nullable().describe("Device brand"),
        manufacturer: z.string().nullable().describe("Device manufacturer"),
        androidVersion: z.string().nullable().describe("Android release version"),
        sdkLevel: z.number().int().nullable().describe("Android SDK API level"),
        screenWidth: z.number().int().describe("Screen width in pixels"),
        screenHeight: z.number().int().describe("Screen height in pixels"),
        batteryLevel: z.number().int().nullable().describe("Battery level percentage"),
      },
      annotations: {
        title: "Device Info",
        readOnlyHint: true,
        openWorldHint: true,
      },
    },
    async ({ serial }) => {
      try {
        const s = await resolveSerial(serial);
        const [model, brand, manufacturer, version, sdk, screenSize, battery] =
          await Promise.all([
            getDeviceProperty(s, "ro.product.model"),
            getDeviceProperty(s, "ro.product.brand"),
            getDeviceProperty(s, "ro.product.manufacturer"),
            getDeviceProperty(s, "ro.build.version.release"),
            getDeviceProperty(s, "ro.build.version.sdk"),
            getScreenSize(s),
            execAdbShell(s, "dumpsys battery"),
          ]);

        const batteryMatch = battery.match(/level:\s*(\d+)/);
        const batteryLevel = batteryMatch ? parseInt(batteryMatch[1], 10) : null;

        const info = {
          serial: s,
          model: model || null,
          brand: brand || null,
          manufacturer: manufacturer || null,
          androidVersion: version || null,
          sdkLevel: sdk ? parseInt(sdk, 10) : null,
          screenWidth: screenSize.width,
          screenHeight: screenSize.height,
          batteryLevel,
        };

        return {
          content: [{ type: "text", text: JSON.stringify(info) }],
          structuredContent: info,
        };
      } catch (error) {
        const err = error as Error;
        return toolError(`Failed to get device info: ${err.message}`);
      }
    }
  );

  server.registerTool(
    "screen_on",
    {
      description: "Wake the device screen (turn screen on)",
      inputSchema: {
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: actionOutputSchema,
      annotations: {
        title: "Turn Screen On",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ serial }) => {
      try {
        const s = await resolveSerial(serial);

        if (hasActiveSession(s)) {
          sendControlMessage(s, serializeSetDisplayPower(true));
          // Clear the remembered panel-off state before WAKEUP;
          // otherwise scrcpy turns the panel off again.
          await keyEventViaScrcpy(s, KEYCODE_WAKEUP);
          return actionOk(`Screen turned on for device ${s} (via scrcpy)`);
        }

        await execAdbShell(s, "input keyevent KEYCODE_WAKEUP");
        return actionOk(`Screen turned on for device ${s}`);
      } catch (error) {
        const err = error as Error;
        return toolError(`Failed to turn screen on: ${err.message}`);
      }
    }
  );

  server.registerTool(
    "screen_off",
    {
      description: "Turn the device screen off",
      inputSchema: {
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: actionOutputSchema,
      annotations: {
        title: "Turn Screen Off",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ serial }) => {
      try {
        const s = await resolveSerial(serial);

        if (hasActiveSession(s)) {
          sendControlMessage(s, serializeSetDisplayPower(false));
          return actionOk(`Screen turned off for device ${s} (via scrcpy)`);
        }

        await execAdbShell(s, "input keyevent KEYCODE_SLEEP");
        return actionOk(`Screen turned off for device ${s}`);
      } catch (error) {
        const err = error as Error;
        return toolError(`Failed to turn screen off: ${err.message}`);
      }
    }
  );

  server.registerTool(
    "connect_wifi",
    {
      description: "Switch the device to ADB over Wi-Fi and connect to it. The device must be on Wi-Fi and plugged in over USB. Returns the address to use as serial from then on. When it returns the Wi-Fi link is up and the USB cable can be unplugged; tell the user. After unplugging, device_list shows the device only at that address. ADB restarts on the device, which stops an active scrcpy session: start a new one with the returned address.",
      inputSchema: {
        port: z
          .number()
          .int()
          .optional()
          .default(5555)
          .describe("TCP port for ADB connection (default: 5555)"),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: {
        success: z.boolean().describe("Whether the wireless connection was established"),
        address: z.string().optional().describe("The host:port the device was connected on; use it as serial"),
        sessionStopped: z.boolean().optional().describe("Whether a scrcpy session was stopped to make the switch"),
        message: z.string().describe("Human-readable description of the result"),
      },
      annotations: {
        title: "Connect over Wi-Fi",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ port, serial }) => {
      // Outside the try, so a failure after the session was stopped still
      // reports that it was.
      let sessionStopped = false;
      try {
        const s = await resolveSerial(serial);

        // Read the address while USB still works: `adb tcpip` restarts adbd,
        // which drops the USB connection for a few seconds.
        const ip = pickWifiIp(await execAdbShell(s, "ip -4 -o addr"));
        if (!ip) {
          return toolError("Could not determine device IP address. Ensure the device is connected to WiFi.");
        }
        const address = `${ip}:${port}`;

        // The restart would cut the session off; stopping it first restores the
        // settings it changed and frees its port forwarding. Waiting on the
        // per-device queue also catches a session that is still starting.
        sessionStopped = await stopSession(s);
        if (sessionStopped) stopMjpegServer(s);

        await execAdb(["-s", s, "tcpip", String(port)], 10000);
        // Let USB come back before returning, so the device does not vanish
        // from device_list and USB commands right after the switch.
        try {
          await waitForAdbdRestart(s);
        } catch (error) {
          console.error(`[connect_wifi] ${s} did not come back over USB: ${(error as Error).message}`);
        }
        await connectOverWifi(address);

        const message = connectWifiMessage(address, s, sessionStopped);
        return actionOk(message, { address, sessionStopped });
      } catch (error) {
        const err = error as Error;
        if (!sessionStopped) return toolError(`Failed to connect via WiFi: ${err.message}`);
        return toolError(
          `Failed to connect via WiFi: ${err.message}. The scrcpy session was stopped before ` +
            "the switch; start it again with start_session.",
          { sessionStopped }
        );
      }
    }
  );

  server.registerTool(
    "disconnect_wifi",
    {
      description: "Disconnect from a wireless ADB device",
      inputSchema: {
        address: z.string().describe("Device address (e.g., 192.168.1.100:5555)"),
      },
      outputSchema: actionOutputSchema,
      annotations: {
        title: "Disconnect Wi-Fi",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ address }) => {
      try {
        await execAdb(["disconnect", address]);
        return actionOk(`Disconnected from ${address}`);
      } catch (error) {
        const err = error as Error;
        return toolError(`Failed to disconnect from ${address}: ${err.message}`);
      }
    }
  );

  server.registerTool(
    "rotate_device",
    {
      description: "Rotate the device screen between portrait and landscape (requires active scrcpy session). When the session has video, it returns once the screen has turned, at most 3 s, and the message says if it did not (the app in front may be locked to one orientation); without video it returns as soon as the rotation is sent.",
      inputSchema: {
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: actionOutputSchema,
      annotations: {
        title: "Rotate Device",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ serial }) => {
      let s = "unknown"
      try {
        s = await resolveSerial(serial)

        const sessionError = requireActiveSession(s, "rotate_device")
        if (sessionError) {
          return toolError(sessionError.message)
        }

        // Wait for the frames to turn, so the next screenshot or tap sees the
        // new orientation: on the device the rotation starts about 0.6 s later.
        const turned = getSession(s)?.videoSocket ? waitForFrameSizeChange(s, ROTATE_WAIT_MS) : null
        sendControlMessage(s, serializeRotateDevice())
        if (!turned) return actionOk(`Rotation sent to ${s}`)
        const size = await turned
        if (!size) {
          return actionOk(
            `Rotation sent to ${s}, but the screen did not change orientation within ${ROTATE_WAIT_MS / 1000} s. ` +
              "The app in front may be locked to one orientation; take a screenshot to check."
          )
        }
        return actionOk(`Device rotated for ${s}: the screen is now ${size.width > size.height ? "landscape" : "portrait"}`)
      } catch (error) {
        const err = error as Error
        return toolError(`Failed to rotate device: ${err.message}`, { serial: s || "unknown" })
      }
    }
  )

  server.registerTool(
    "expand_notifications",
    {
      description: "Expand the notification panel (requires active scrcpy session)",
      inputSchema: {
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: actionOutputSchema,
      annotations: {
        title: "Expand Notifications",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ serial }) => {
      let s = "unknown"
      try {
        s = await resolveSerial(serial)

        const sessionError = requireActiveSession(s, "expand_notifications")
        if (sessionError) {
          return toolError(sessionError.message)
        }

        sendControlMessage(s, serializeExpandNotificationPanel())
        return actionOk(`Notification panel expanded for ${s}`)
      } catch (error) {
        const err = error as Error
        return toolError(`Failed to expand notifications: ${err.message}`, { serial: s })
      }
    }
  )

  server.registerTool(
    "expand_settings",
    {
      description: "Expand the quick settings panel (requires active scrcpy session)",
      inputSchema: {
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: actionOutputSchema,
      annotations: {
        title: "Expand Quick Settings",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ serial }) => {
      let s = "unknown"
      try {
        s = await resolveSerial(serial)

        const sessionError = requireActiveSession(s, "expand_settings")
        if (sessionError) {
          return toolError(sessionError.message)
        }

        sendControlMessage(s, serializeExpandSettingsPanel())
        return actionOk(`Quick settings panel expanded for ${s}`)
      } catch (error) {
        const err = error as Error
        return toolError(`Failed to expand settings: ${err.message}`, { serial: s })
      }
    }
  )

  server.registerTool(
    "collapse_panels",
    {
      description: "Collapse all open panels (notification, settings) (requires active scrcpy session)",
      inputSchema: {
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: actionOutputSchema,
      annotations: {
        title: "Collapse Panels",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ serial }) => {
      let s = "unknown"
      try {
        s = await resolveSerial(serial)

        const sessionError = requireActiveSession(s, "collapse_panels")
        if (sessionError) {
          return toolError(sessionError.message)
        }

        sendControlMessage(s, serializeCollapsePanels())
        return actionOk(`Panels collapsed for ${s}`)
      } catch (error) {
        const err = error as Error
        return toolError(`Failed to collapse panels: ${err.message}`, { serial: s })
      }
    }
  )
}
