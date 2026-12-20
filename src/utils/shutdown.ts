import { stopAllSessions } from "./scrcpy.js"
import { stopAllMjpegServers } from "./mjpeg.js"
import { discardAllClips, finishAllRecordings, refuseNewAudioProcesses } from "./audio.js"
import { stopAllScreenRecordings } from "./screen-record.js"

export const SHUTDOWN_TIMEOUT_MS = 5000

const SHUTDOWN_SIGNALS: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"]

export interface ShutdownOptions {
  /** Ends when the client goes away (default: process.stdin). */
  input?: NodeJS.EventEmitter
  /** Receives the termination signals (default: process). */
  signals?: NodeJS.EventEmitter
  /** Stops what the server started (default: streams, viewers and sessions). */
  cleanup?: () => Promise<void>
  /** Called once the clean-up has finished or timed out (default: process.exit). */
  exit?: (code: number) => void
  timeoutMs?: number
}

/**
 * Starts stopping device screen recordings before anything else, so their
 * signal is on its way even if the client kills the server soon afterwards.
 * Stops the MJPEG servers (and their viewer windows), then every session;
 * waits for screen and audio recordings to finish their files and deletes the
 * temp files of audio clips still being captured. No audio or screen-recording
 * process can start once this has begun, so the sweeps cover all there will be.
 */
export async function stopEverything(): Promise<void> {
  const screenRecordings = stopAllScreenRecordings()
  refuseNewAudioProcesses()
  try {
    stopAllMjpegServers()
  } catch (err) {
    console.error("[scrcpy-mcp] Stopping the video streams at shutdown failed:", err)
  }
  await Promise.all([screenRecordings, stopAllSessions(), discardAllClips(), finishAllRecordings()])
}

/**
 * Stops the sessions when the client goes away, then exits. Without this the
 * server neither ended its sessions nor closed the ffplay windows it opened:
 * a viewer stayed on screen, frozen, after the client quit, and a server whose
 * client died kept running with its session open on the device (its sockets
 * keep Node's event loop alive), holding the device's encoder. Stopping a
 * session also restores the device settings the session changed.
 *
 * Returns the shutdown function, which runs at most once.
 */
export function installShutdownHandlers(options: ShutdownOptions = {}): (reason: string) => void {
  const input = options.input ?? process.stdin
  const signals = options.signals ?? process
  const cleanup = options.cleanup ?? stopEverything
  const exit = options.exit ?? ((code: number) => process.exit(code))
  const timeoutMs = options.timeoutMs ?? SHUTDOWN_TIMEOUT_MS

  let started = false
  const shutdown = (reason: string) => {
    if (started) return
    started = true
    console.error(`[scrcpy-mcp] Shutting down (${reason})`)

    // A device that is out of reach can make adb hang: exit anyway.
    const timer = setTimeout(() => {
      console.error(`[scrcpy-mcp] Clean-up did not finish within ${timeoutMs}ms, exiting`)
      exit(0)
    }, timeoutMs)
    timer.unref?.()

    cleanup()
      .catch((err) => console.error("[scrcpy-mcp] Clean-up at shutdown failed:", err))
      .finally(() => {
        clearTimeout(timer)
        exit(0)
      })
  }

  input.once("end", () => shutdown("stdin ended"))
  input.once("close", () => shutdown("stdin closed"))
  for (const signal of SHUTDOWN_SIGNALS) {
    signals.once(signal, () => shutdown(signal))
  }
  return shutdown
}
