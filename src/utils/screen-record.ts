import type { ChildProcess } from "child_process"
import { execAdbShell, shellQuote } from "./adb.js"
import type { ProcessExit } from "./process.js"

export interface RecordingSession {
  proc: ChildProcess;
  remotePath: string;
  /** The device's recording generation when it started (see recordingGenerations). */
  generation: number;
  /** Set by screen_record_stop, so a start still in its grace wait can tell. */
  stopped?: boolean;
}

export const recordingSessions: Map<string, RecordingSession> = new Map()

// A start must wait until an earlier stop has finished its device-side process
// lookup: that lookup is by output path and could otherwise match the new recording.
// The shutdown waits for these stops too.
export const stoppingRecordings: Map<string, Promise<unknown>> = new Map()

/** A recording that ended on its own, kept until screen_record_stop collects it. */
export interface FinishedRecording {
  remotePath: string;
  exit: ProcessExit;
  /** What screenrecord printed, for a recording that ended with an error. */
  output: string;
  /** The screenrecord process it came from, so a failed start can drop its own. */
  proc?: ChildProcess;
  /** Stopped by screen_record_stop, kept only because pulling it failed. */
  stoppedByStop?: boolean;
  /** False when device-side finalization failed or exceeded its deadline. */
  finishedWriting?: boolean;
  /** The generation of the recording it came from. */
  generation?: number;
}

// screenrecord ends by itself at its time limit (duration, or the device's
// own limit, usually 180 s) or on an error. Without this the recording was
// simply forgotten: screen_record_stop answered that nothing was recording and
// could no longer pull the file it had written.
export const finishedRecordings: Map<string, FinishedRecording> = new Map()

// Counts screen_record_start calls per device. A recording whose pull failed
// is only put back for a retry while its generation is still the latest: a
// newer recording may have started, ended and been collected during the pull,
// leaving nothing in either map to show that this one was superseded.
export const recordingGenerations: Map<string, number> = new Map()

let shuttingDown = false

export function isScreenRecordingShuttingDown(): boolean {
  return shuttingDown
}

/** Refuse a process that would outlive the shutdown sweep. */
export function assertScreenRecordingCanStart(): void {
  if (shuttingDown) throw new Error("The server is shutting down")
}

/**
 * The pattern `pgrep -f` finds the screenrecord process that records to
 * remotePath by, anchored so it matches nothing else (the shell running pgrep
 * included). Exported for tests.
 */
export function screenrecordPattern(remotePath: string): string {
  const path = remotePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return `^([^ ]*/)?screenrecord (.* )?${path}$`
}

// How long screen_record_stop waits for screenrecord to finish writing.
const SCREEN_RECORD_FINISH_TIMEOUT_MS = 10000

/**
 * Stop screenrecord on the device with SIGINT and wait for it to exit, which
 * is when it has finished writing the file. Until then the file has no index
 * and does not play, and the exit of the local `adb shell` client does not
 * show that it is done: signalling that client ends it at once, while
 * screenrecord is still writing. Returns whether it exited in time.
 */
export async function stopScreenrecordOnDevice(
  serial: string, remotePath: string
): Promise<boolean> {
  const deadline = Date.now() + SCREEN_RECORD_FINISH_TIMEOUT_MS
  const pattern = shellQuote(screenrecordPattern(remotePath))
  // Not `pkill -f`: toybox's pkill also signals the shell running it.
  await execAdbShell(
    serial,
    `p=$(pgrep -f ${pattern}); status=$?; [ "$status" -le 1 ] || exit "$status"; [ -z "$p" ] || kill -INT $p`,
    Math.max(1, deadline - Date.now()),
  )
  for (;;) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return false
    const state = await execAdbShell(
      serial,
      `pgrep -f ${pattern} >/dev/null; status=$?; if [ "$status" -eq 0 ]; then echo running; elif [ "$status" -eq 1 ]; then echo done; else exit "$status"; fi`,
      remaining,
    )
    if (state === "done") return true
    const pause = Math.min(250, deadline - Date.now())
    if (pause <= 0) return false
    await new Promise((resolve) => setTimeout(resolve, pause))
  }
}

const SCREEN_RECORD_SIGNAL_RETRY_MS = 100

/** The last digits of SigCgt in which the bit of SIGINT (0x2) is not set. Exported for tests. */
export const SIGINT_NOT_CAUGHT_DIGITS = "014589cd"

/** Stop a recording with one signal, also if another stop may have signalled it already. */
export async function stopRecordingAtShutdown(
  serial: string, recording: RecordingSession
): Promise<void> {
  let closed = (recording.proc.exitCode !== null && recording.proc.exitCode !== undefined) ||
    (recording.proc.signalCode !== null && recording.proc.signalCode !== undefined)
  const localClosed = new Promise<void>((resolve) => {
    if (closed) {
      resolve()
      return
    }
    recording.proc.once("close", () => {
      closed = true
      resolve()
    })
  })
  const pattern = shellQuote(screenrecordPattern(recording.remotePath))
  // screenrecord catches SIGINT (0x2 in SigCgt) only until its first stop
  // signal; a second one ends it before the file is complete. One that does not
  // catch it is stopping already, or has not set itself up yet, so it counts as
  // not found and is looked up again.
  const command =
    `p=$(pgrep -f ${pattern}); status=$?; [ "$status" -le 1 ] || exit "$status"; state=not-found; ` +
    `for i in $p; do grep -q "SigCgt.*[${SIGINT_NOT_CAUGHT_DIGITS}]$" /proc/$i/status 2>/dev/null || ` +
    `{ kill -INT $i && state=signalled; }; done; echo $state`

  let failed = false
  while (!closed) {
    try {
      const state = await Promise.race([
        execAdbShell(serial, command),
        localClosed.then(() => null),
      ])
      if (state === null || state === "signalled") break
    } catch (error) {
      if (!failed) {
        console.error(`[screenrecord ${serial}] Could not stop screenrecord at shutdown, trying again: ${(error as Error).message}`)
      }
      failed = true
    }
    await Promise.race([
      new Promise((resolve) => setTimeout(resolve, SCREEN_RECORD_SIGNAL_RETRY_MS)),
      localClosed,
    ])
  }

  // Left to close on its own, the local adb client does so once screenrecord
  // has exited, which is when the file is complete. Killing it would lose that.
  await localClosed
}

/** Stop every active recording and refuse starts that would escape this sweep. */
export async function stopAllScreenRecordings(): Promise<void> {
  shuttingDown = true
  const stopping = [...recordingSessions].map(([serial, recording]) => {
    recordingSessions.delete(serial)
    recording.stopped = true
    return stopRecordingAtShutdown(serial, recording)
  })
  // A screen_record_stop in progress sends its own signal.
  await Promise.allSettled([...stopping, ...stoppingRecordings.values()])
}
