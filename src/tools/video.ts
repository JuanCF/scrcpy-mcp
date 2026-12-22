import { McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"
import { resolveSerial } from "../utils/adb.js"
import { hasActiveSession, getSession, startSession } from "../utils/scrcpy.js"
import { startMjpegServer, startStreamViewer, stopMjpegServer, isMjpegServerRunning } from "../utils/mjpeg.js"

export function registerVideoTools(server: McpServer): void {
  server.registerTool(
    "start_video_stream",
    {
      description: "Start an HTTP MJPEG video stream of the device screen and open a viewer window (ffplay). Starts a scrcpy session automatically if needed.",
      inputSchema: {
        serial: z.string().optional().describe("Device serial number"),
        port: z.number().int().min(1024).max(65535).optional().default(7183).describe("HTTP port for the MJPEG stream (default 7183)"),
      },
      outputSchema: {
        status: z.string().describe("Stream status (e.g. 'started')"),
        url: z.string().describe("HTTP URL of the MJPEG stream"),
        screenSize: z.object({
          width: z.number().int().describe("Native display width"),
          height: z.number().int().describe("Native display height"),
        }).describe("Native display resolution in the device's current orientation (width and height swap when it rotates; if the session has no video stream the rotation cannot be detected and this stays the natural-orientation size) — tap/swipe use these native coordinates (no scaling)"),
        viewer: z.string().describe("Viewer status message"),
      },
      annotations: {
        title: "Start Video Stream",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ serial, port }) => {
      try {
        const s = await resolveSerial(serial)
        let session = getSession(s)
        if (!session || !hasActiveSession(s)) {
          session = await startSession(s)
        }
        if (!session.videoAvailable) {
          throw new Error(
            "The scrcpy session has no video, possibly because the device has no usable " +
            "H.264 encoder. Use screenshot instead."
          )
        }
        if (!session.videoProcess) {
          throw new Error(
            "The video decoder (ffmpeg) is not running. Call stop_session, then " +
            "start_video_stream again to use a fresh session."
          )
        }
        const url = await startMjpegServer(s, port)

        const viewer = await startStreamViewer(s, url)

        const structured = {
          status: "started",
          url,
          screenSize: session.screenSize,
          viewer: viewer.opened
            ? "ffplay window opened"
            : `No viewer window: ${viewer.reason}. Open the stream URL manually.`,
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
              message: `Failed to start video stream: ${err.message}`,
            }),
          }],
          isError: true as const,
        }
      }
    }
  )

  server.registerTool(
    "stop_video_stream",
    {
      description: "Stop the HTTP MJPEG video stream and close the viewer window for a device.",
      inputSchema: {
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: {
        status: z.string().describe("Stream status (e.g. 'stopped')"),
        message: z.string().describe("Human-readable status message"),
      },
      annotations: {
        title: "Stop Video Stream",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ serial }) => {
      try {
        const s = await resolveSerial(serial)
        if (!isMjpegServerRunning(s)) {
          return {
            content: [{
              type: "text",
              text: JSON.stringify({
                status: "error",
                message: "No video stream is running for this device.",
              }),
            }],
            isError: true as const,
          }
        }
        stopMjpegServer(s)
        const structured = { status: "stopped", message: "Video stream stopped." }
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
              message: `Failed to stop video stream: ${err.message}`,
            }),
          }],
          isError: true as const,
        }
      }
    }
  )
}
