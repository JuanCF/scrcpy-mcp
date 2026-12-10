import { spawn, ChildProcess } from "child_process"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import { execAdb, execAdbRaw, resolveSerial } from "../utils/adb.js"
import { ADB_PATH } from "../utils/constants.js"
import { getSession, getLatestFrame } from "../utils/scrcpy.js"
import { describeExit, earlyExit, outputTail, type ProcessExit } from "../utils/process.js"

interface RecordingSession {
  proc: ChildProcess;
  remotePath: string;
  /** Set by screen_record_stop, so a start still in its grace wait can tell. */
  stopped?: boolean;
}

const recordingSessions: Map<string, RecordingSession> = new Map();

/** A recording that ended on its own, kept until screen_record_stop collects it. */
export interface FinishedRecording {
  remotePath: string;
  exit: ProcessExit;
  /** What screenrecord printed, for a recording that ended with an error. */
  output: string;
}

// screenrecord ends by itself at its time limit (duration, or the device's
// own limit, usually 180 s) or on an error. Without this the recording was
// simply forgotten: screen_record_stop answered that nothing was recording and
// could no longer pull the file it had written.
const finishedRecordings: Map<string, FinishedRecording> = new Map();

/** How a recording that ended on its own is described. Exported for tests. */
export function describeFinishedRecording(serial: string, finished: FinishedRecording): string {
  if (finished.exit.code === 0) {
    return `Recording on device ${serial} had already ended on its own (time limit reached).`
  }
  return `Recording on device ${serial} had already ended on its own with an error ` +
    `(${describeExit(finished.exit)})` + (finished.output ? `: ${finished.output}` : "") + "."
}

// How long screen_record_start watches screenrecord before reporting it as
// recording. A failing screenrecord exits within about half a second.
const SCREEN_RECORD_STARTUP_GRACE_MS = 1000

export function registerVisionTools(server: McpServer) {
  server.registerTool(
    "screenshot",
    {
      description: "Take a screenshot of the Android device screen. Returns the image as base64.",
      inputSchema: {
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: {
        mimeType: z.string().describe("MIME type of the returned image"),
        encoding: z.string().describe("Encoding of the image data in the content block"),
        source: z.string().describe("Capture path used (scrcpy frame or adb screencap)"),
      },
      annotations: {
        title: "Screenshot",
        readOnlyHint: true,
        openWorldHint: true,
      },
    },
    async ({ serial }) => {
      const s = await resolveSerial(serial);

      const session = getSession(s);
      if (session && session.controlSocket && !session.controlSocket.destroyed) {
        const frame = getLatestFrame(s);
        if (frame && frame.length > 0) {
          return {
            content: [
              {
                type: "image" as const,
                data: frame.toString("base64"),
                mimeType: "image/jpeg",
              },
            ],
            structuredContent: { mimeType: "image/jpeg", encoding: "base64", source: "scrcpy" },
          };
        }
      }

      const pngBuffer = await execAdbRaw(["-s", s, "exec-out", "screencap", "-p"]);

      return {
        content: [
          {
            type: "image" as const,
            data: pngBuffer.toString("base64"),
            mimeType: "image/png",
          },
        ],
        structuredContent: { mimeType: "image/png", encoding: "base64", source: "adb" },
      };
    }
  );

  server.registerTool(
    "screen_record_start",
    {
      description: "Start recording the screen. Recording continues until screen_record_stop is called.",
      inputSchema: {
        serial: z.string().optional().describe("Device serial number"),
        remotePath: z
          .string()
          .optional()
          .default("/sdcard/scrcpy-mcp-recording.mp4")
          .describe("Path on device to save recording"),
        duration: z
          .number()
          .optional()
          .describe("Max recording duration in seconds (optional, device limit usually 180s)"),
      },
      outputSchema: {
        success: z.boolean().describe("Whether recording was started"),
        message: z.string().describe("Human-readable status message"),
        remotePath: z.string().optional().describe("Path on the device where the recording is saved"),
      },
      annotations: {
        title: "Start Screen Recording",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ serial, remotePath, duration }) => {
      const s = await resolveSerial(serial);

      if (recordingSessions.has(s)) {
        const message = `Recording already in progress for device ${s}`;
        return {
          content: [{ type: "text" as const, text: message }],
          structuredContent: { success: false, message },
        };
      }

      const args = ["-s", s, "shell", "screenrecord"];
      if (duration !== undefined) {
        args.push("--time-limit", String(duration));
      }
      args.push(remotePath);

      const proc = spawn(ADB_PATH, args)
      // Registered at once, before anything is awaited: while it is still
      // starting, a second screen_record_start for the device is refused and
      // screen_record_stop can stop it.
      const recording: RecordingSession = { proc, remotePath }
      recordingSessions.set(s, recording)
      // A new recording supersedes one that ended on its own and was never
      // collected.
      finishedRecordings.delete(s)
      const forget = () => {
        if (recordingSessions.get(s) === recording) recordingSessions.delete(s)
      }
      const output = outputTail([proc.stdout, proc.stderr])
      // Ending on its own, rather than through screen_record_stop or a failed
      // start (which forget it first), keeps it for screen_record_stop.
      proc.on("close", (code, signal) => {
        if (recordingSessions.get(s) !== recording) return
        recordingSessions.delete(s)
        finishedRecordings.set(s, { remotePath, exit: { code, signal }, output: output() })
      })
      proc.stderr?.on("data", (data) => {
        console.error(`[screenrecord ${s}] ${data}`)
      })

      const spawnError = await new Promise<Error | null>((resolve) => {
        proc.once("spawn", () => resolve(null))
        proc.once("error", (err) => resolve(err))
      })
      if (spawnError) {
        forget()
        console.error(`[screenrecord ${s}] Failed to start: ${spawnError.message}`)
        return {
          content: [
            {
              type: "text" as const,
              text: `Failed to start recording on device ${s}: ${spawnError.message}`,
            },
          ],
          isError: true as const,
        }
      }

      // adb spawning is not screenrecord recording: it fails within a moment
      // when it cannot open the output file or the encoder, or the device
      // denies it (SELinux on some Android 16 builds), and exits non-zero.
      // A clean exit only means a very short time limit already ran out.
      const exit = await earlyExit(proc, SCREEN_RECORD_STARTUP_GRACE_MS)
      if (recording.stopped) {
        const message = `Recording on device ${s} was stopped by screen_record_stop while it was starting. Whatever it recorded is at ${remotePath}`
        return {
          content: [{ type: "text" as const, text: message }],
          structuredContent: { success: false, message, remotePath },
        }
      }
      if (exit && exit.code !== 0) {
        forget()
        const said = output()
        const message = `screenrecord failed on device ${s} (${describeExit(exit)})` +
          (said ? `: ${said}` : "")
        return {
          content: [{ type: "text" as const, text: message }],
          isError: true as const,
        }
      }


      const message = exit
        ? `Recording on device ${s} already finished (time limit reached). Saved to ${remotePath}`
        : `Recording started on device ${s}. Will save to ${remotePath}`
      return {
        content: [{ type: "text" as const, text: message }],
        structuredContent: { success: true, message, remotePath },
      }
    }
  );

  server.registerTool(
    "screen_record_stop",
    {
      description: "Stop screen recording and optionally pull the file to the host.",
      inputSchema: {
        serial: z.string().optional().describe("Device serial number"),
        pullToHost: z
          .boolean()
          .optional()
          .default(false)
          .describe("Pull the recording to the host machine"),
        localPath: z
          .string()
          .optional()
          .describe("Local path to save recording (only if pullToHost is true)"),
      },
      outputSchema: {
        success: z.boolean().describe("Whether recording was stopped"),
        message: z.string().describe("Human-readable status message"),
        localPath: z.string().optional().describe("Host path the recording was pulled to, if requested"),
      },
      annotations: {
        title: "Stop Screen Recording",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ serial, pullToHost, localPath }) => {
      const s = await resolveSerial(serial);

      const session = recordingSessions.get(s);
      let remotePath: string;
      let summary: string;
      if (session) {
        remotePath = session.remotePath;
        session.stopped = true;
        recordingSessions.delete(s);

        session.proc.kill("SIGINT");

        await Promise.race([
          new Promise<void>((resolve) => session.proc.once("close", () => resolve())),
          new Promise<void>((resolve) => setTimeout(resolve, 2000)),
        ]);
        summary = "Recording stopped";
      } else {
        const finished = finishedRecordings.get(s);
        if (!finished) {
          const message = `No recording in progress for device ${s}`;
          return {
            content: [{ type: "text" as const, text: message }],
            structuredContent: { success: false, message },
          };
        }
        finishedRecordings.delete(s);
        remotePath = finished.remotePath;
        summary = describeFinishedRecording(s, finished).replace(/\.$/, "");
      }

      if (pullToHost) {
        const targetPath = localPath || `./recording-${s}.mp4`;
        try {
          await execAdb(["-s", s, "pull", remotePath, targetPath]);
          const message = `${summary}; saved to ${targetPath}`;
          return {
            content: [{ type: "text" as const, text: message }],
            structuredContent: { success: true, message, localPath: targetPath },
          };
        } catch (error) {
          const err = error as Error;
          return {
            content: [
              {
                type: "text" as const,
                text: `Failed to pull recording from ${remotePath} to ${targetPath}: ${err.message}`,
              },
            ],
            isError: true as const,
          };
        }
      }

      const message = `${summary}. File saved on device at ${remotePath}`;
      return {
        content: [{ type: "text" as const, text: message }],
        structuredContent: { success: true, message },
      };
    }
  );
}
