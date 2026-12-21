import { McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"
import { resolveSerial } from "../utils/adb.js"
import { startSession, stopSession, detectScrcpyVersionInfo } from "../utils/scrcpy.js"
import { stopMjpegServer } from "../utils/mjpeg.js"

export function registerSessionTools(server: McpServer): void {
  server.registerTool(
    "start_session",
    {
      description: "Start a scrcpy session for fast input control and screenshots. When a session is active, tap/swipe/text/screenshot are 10-50x faster. Options left out keep the running session's values; documented defaults apply only to a new session. A restart is refused while audio is being recorded, streamed or captured. Requires scrcpy-server to be installed.",
      inputSchema: {
        serial: z.string().optional().describe("Device serial number"),
        maxSize: z.number().int().positive().optional().describe("Max screen dimension in pixels (default 1024 for a new session)"),
        maxFps: z.number().int().positive().optional().describe("Max frames per second (default 30 for a new session)"),
        audio: z.boolean().optional().describe("Enable audio capture (opt-in; default false for a new session). The default source output mutes the device speakers while capturing."),
        audioSource: z.enum([
          "output", "playback", "mic", "mic-unprocessed", "mic-camcorder",
          "mic-voice-recognition", "mic-voice-communication",
          "voice-call", "voice-call-uplink", "voice-call-downlink",
          "voice-performance",
        ]).optional().describe("Audio source (default output for a new session)"),
        audioDup: z.boolean().optional().describe("Keep device playback audible when using playback source (default false for a new session; Android 13+)"),
        stayAwake: z.boolean().optional().describe("Keep the device on while the session lasts (scrcpy --stay-awake; default false for a new session). Only applies while the device is plugged in; the original setting is restored when the session ends."),
        screenOffTimeout: z.number().int().positive().optional().describe("Screen-off timeout in seconds to apply while the session lasts (scrcpy --screen-off-timeout). Works on battery too, unlike stayAwake. Needs scrcpy 2.5+; the original timeout is restored when the session ends."),
      },
      outputSchema: {
        status: z.string().describe("Session status (e.g. 'connected')"),
        serial: z.string().describe("Resolved device serial"),
        screenSize: z.object({
          width: z.number().int().describe("Native display width"),
          height: z.number().int().describe("Native display height"),
        }).describe("Native display resolution in the device's current orientation (width and height swap when it rotates; when videoAvailable is false the rotation cannot be detected and this stays the natural-orientation size) — tap/swipe use these native coordinates, matching ui_dump / ui_find_element bounds directly (no scaling)"),
        videoAvailable: z.boolean().describe("Whether the scrcpy video stream is up. When false, the session still works for input/clipboard but screenshots fall back to adb screencap."),
        audioAvailable: z.boolean().describe("Whether audio capture is active. When false, audio was unavailable (Android < 11 or capture failure)."),
        message: z.string().describe("Human-readable status message"),
      },
      annotations: {
        title: "Start scrcpy Session",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({
      serial, maxSize, maxFps, audio, audioSource, audioDup, stayAwake, screenOffTimeout,
    }) => {
      try {
        const s = await resolveSerial(serial)
        const session = await startSession(s, {
          maxSize, maxFps, audio, audioSource, audioDup, stayAwake, screenOffTimeout,
        })
        const structured = {
          status: "connected",
          serial: s,
          screenSize: session.screenSize,
          videoAvailable: session.videoAvailable,
          audioAvailable: session.audioAvailable,
          message: session.videoAvailable
            ? "scrcpy session active. Input and screenshots will use the fast path."
            : "scrcpy session active for input, but the video stream is unavailable on this device; screenshots will fall back to adb screencap.",
        }
        return {
          content: [{ type: "text", text: JSON.stringify(structured) }],
          structuredContent: structured,
        }
      } catch (error) {
        const err = error as Error
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              status: "error",
              message: `Failed to start scrcpy session: ${err.message}`,
            }),
          }],
          isError: true as const,
        }
      }
    }
  )

  server.registerTool(
    "stop_session",
    {
      description: "Stop the active scrcpy session. Tools will fall back to ADB commands.",
      inputSchema: {
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: {
        success: z.boolean().describe("Whether the session was stopped"),
        message: z.string().describe("Human-readable status message"),
      },
      annotations: {
        title: "Stop scrcpy Session",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ serial }) => {
      try {
        const s = await resolveSerial(serial)
        await stopSession(s)
        stopMjpegServer(s)
        const message = "scrcpy session stopped. Tools will use ADB fallback."
        return {
          content: [{ type: "text", text: message }],
          structuredContent: { success: true, message },
        }
      } catch (error) {
        const err = error as Error
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              error: true,
              message: `Failed to stop scrcpy session: ${err.message}`,
            }),
          }],
          isError: true as const,
        }
      }
    }
  )

  server.registerTool(
    "version",
    {
      description: "Report the version of the scrcpy-server a session pushes, and where it came from: the SCRCPY_SERVER_VERSION environment variable, the scrcpy client of the same install, or a built-in default.",
      inputSchema: {},
      outputSchema: {
        version: z.string().describe("Scrcpy version string (e.g. '4.0', '2.7')"),
        source: z.enum(["env", "binary", "server-sibling", "package-manager", "default"]).describe("Which rung resolved the install: 'env' (SCRCPY_SERVER_VERSION env var), 'binary' (the scrcpy client found on PATH), 'server-sibling' (the client belonging to the server SCRCPY_SERVER_PATH names), 'package-manager' (the client of an install reported by dpkg/pacman/rpm/apk/brew), or 'default' (built-in constant)"),
      },
      annotations: {
        title: "Scrcpy Version",
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const { version, source } = detectScrcpyVersionInfo()
      return {
        content: [{ type: "text" as const, text: `${version} (source: ${source})` }],
        structuredContent: { version, source },
      }
    }
  )
}
