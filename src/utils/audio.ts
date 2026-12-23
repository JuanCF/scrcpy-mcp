import { spawn, ChildProcess, execFileSync } from "child_process"
import * as fs from "fs"
import * as net from "net"
import * as os from "os"
import * as path from "path"
import {
  AUDIO_SAMPLE_RATE,
  AUDIO_CHANNELS,
  AUDIO_CHANNEL_LAYOUT,
  AUDIO_SAMPLE_FORMAT,
  AUDIO_BYTES_PER_SAMPLE,
} from "./constants.js"
import { findFfmpeg, findFfplay, probeBinary } from "./ffmpeg.js"
import { serialForFileName } from "./file-names.js"
import { createPayloadStream, PacketLayout } from "./packets.js"

export interface AudioSink {
  id: string
  write(chunk: Buffer): void
  end(): void
}

interface HubEntry {
  socket: net.Socket
  sinks: Map<string, AudioSink>
  sinkSkips: Map<string, number>
  readonly sampleOffset: number
  onData: (chunk: Buffer) => void
  onError: (err: Error) => void
  onClose: () => void
}

const PCM_FRAME_BYTES = AUDIO_CHANNELS * AUDIO_BYTES_PER_SAMPLE
const hubs = new Map<string, HubEntry>()

const hubStopListeners = new Set<(serial: string) => void>()

export function onAudioHubStopped(listener: (serial: string) => void): () => void {
  hubStopListeners.add(listener)
  return () => {
    hubStopListeners.delete(listener)
  }
}

/**
 * Fan the audio socket's PCM out to the attached sinks. With a layout, the
 * stream is framed (send_frame_meta=true) and the sinks get the packets'
 * payloads, as they arrive; without one, it is raw PCM and they get the chunks
 * as they come. The socket flows from the start, and audio that arrives while
 * no sink is attached is dropped. A joining sink skips to the next stereo sample.
 */
export function startAudioHub(
  serial: string,
  socket: net.Socket,
  initial?: Buffer,
  layout?: PacketLayout
): void {
  stopAudioHub(serial)

  const sinks = new Map<string, AudioSink>()
  const sinkSkips = new Map<string, number>()
  let sampleOffset = 0

  const deliver = (chunk: Buffer) => {
    sampleOffset = (sampleOffset + chunk.length) % PCM_FRAME_BYTES
    for (const [id, sink] of sinks) {
      const skip = sinkSkips.get(id) ?? 0
      if (skip >= chunk.length) {
        sinkSkips.set(id, skip - chunk.length)
        continue
      }
      if (skip > 0) sinkSkips.set(id, 0)
      try {
        sink.write(skip > 0 ? chunk.subarray(skip) : chunk)
      } catch (err) {
        console.error(`[audio] Sink ${id} threw for ${serial}, detaching:`, err)
        sinks.delete(id)
        sinkSkips.delete(id)
      }
    }
  }

  const onData = layout ? createPayloadStream(layout, deliver) : deliver

  const onError = (err: Error) => {
    console.error(`[audio] Socket error for ${serial}:`, err.message)
  }

  const onClose = () => {
    stopAudioHub(serial)
  }

  socket.on("data", onData)
  socket.on("error", onError)
  socket.on("close", onClose)

  hubs.set(serial, {
    socket,
    sinks,
    sinkSkips,
    get sampleOffset() { return sampleOffset },
    onData,
    onError,
    onClose,
  })

  if (initial && initial.length > 0) onData(initial)
  socket.resume()
}

export function attachAudioSink(serial: string, sink: AudioSink): boolean {
  const hub = hubs.get(serial)
  if (!hub) {
    console.error(`[audio] No audio hub for ${serial}; cannot attach sink ${sink.id}`)
    return false
  }
  hub.sinks.set(sink.id, sink)
  hub.sinkSkips.set(sink.id, (PCM_FRAME_BYTES - hub.sampleOffset) % PCM_FRAME_BYTES)
  return true
}

export function detachAudioSink(serial: string, id: string): boolean {
  const hub = hubs.get(serial)
  if (!hub) return false
  const sink = hub.sinks.get(id)
  if (!sink) return false
  hub.sinks.delete(id)
  hub.sinkSkips.delete(id)
  try {
    sink.end()
  } catch (err) {
    console.error(`[audio] Sink ${id} end() threw for ${serial}:`, err)
  }
  return true
}

export function listAudioSinks(serial: string): string[] {
  return Array.from(hubs.get(serial)?.sinks.keys() ?? [])
}

export type AudioSinkKind = "recording" | "playback" | "clip"

// Start tools claim their use before awaiting a restart or process startup, so
// the session lifecycle can see work that is about to use audio as well as the
// sinks already attached to the hub.
const audioClaims = new Map<string, Set<AudioSinkKind>>()

export function claimAudioSink(serial: string, kind: AudioSinkKind): boolean {
  const claims = audioClaims.get(serial) ?? new Set<AudioSinkKind>()
  if (claims.has(kind) || listAudioSinks(serial).includes(kind)) return false
  claims.add(kind)
  audioClaims.set(serial, claims)
  return true
}

export function releaseAudioSink(serial: string, kind: AudioSinkKind): void {
  const claims = audioClaims.get(serial)
  if (!claims) return
  claims.delete(kind)
  if (claims.size === 0) audioClaims.delete(serial)
}

export function hasAudioClaim(serial: string, kind: AudioSinkKind): boolean {
  return audioClaims.get(serial)?.has(kind) ?? false
}

export function listAudioUsers(serial: string, exclude?: AudioSinkKind): string[] {
  const users = new Set<string>([
    ...listAudioSinks(serial),
    ...(audioClaims.get(serial) ?? []),
  ])
  if (exclude) users.delete(exclude)
  return Array.from(users)
}

export function stopAudioHub(serial: string): void {
  const hub = hubs.get(serial)
  if (!hub) return

  hub.socket.off("data", hub.onData)
  hub.socket.off("error", hub.onError)
  hub.socket.off("close", hub.onClose)

  for (const sink of hub.sinks.values()) {
    try {
      sink.end()
    } catch (err) {
      console.error(`[audio] Stopping sink ${sink.id} for ${serial} threw:`, err)
    }
  }
  hub.sinks.clear()
  hub.sinkSkips.clear()
  hubs.delete(serial)

  // Tool-level bookkeeping (recordingSinks/playbackSinks in tools/audio.ts)
  // tracks sinks of its own; without this notification those maps would keep
  // stale entries for sinks the hub just ended.
  for (const listener of hubStopListeners) {
    try {
      listener(serial)
    } catch (err) {
      console.error(`[audio] Hub-stop listener threw for ${serial}:`, err)
    }
  }
}

export interface PlaybackExit {
  code: number | null
  signal: NodeJS.Signals | null
}

export interface PlaybackSink extends AudioSink {
  process: ChildProcess
  /** Settles once ffplay has actually spawned; rejects if the spawn fails. */
  ready: Promise<void>
  /** Settles once ffplay has exited, whether or not it was asked to. */
  exited: Promise<void>
  /** How ffplay exited, or null while it runs. */
  readonly exit: PlaybackExit | null
  /** The last MAX_PLAYBACK_STDERR_BYTES ffplay wrote to stderr. */
  readonly stderr: string
}

// ffplay only writes errors (-loglevel error), and the one that explains an
// exit is the last thing it says.
const MAX_PLAYBACK_STDERR_BYTES = 4096

/**
 * The channel options for ffplay's raw PCM input, from what its pcm demuxer
 * lists in `ffplay -h demuxer=s16le`. FFmpeg 5.1 added `ch_layout`, and
 * FFmpeg 7 removed `channels`, which `-ac` used to set: ffplay 7+ rejects
 * `-ac 2` with "Option not found" and exits at once, while ffplay older than
 * 5.1 (Ubuntu 22.04 ships 4.4) knows only `channels`. Exported for tests.
 */
export function channelArgsFromHelp(help: string): string[] {
  const hasLayout = /^\s*-ch_layout\b/m.test(help)
  const hasChannels = /^\s*-channels\b/m.test(help)
  if (!hasLayout && hasChannels) return ["-ac", String(AUDIO_CHANNELS)]
  return ["-ch_layout", AUDIO_CHANNEL_LAYOUT]
}

const channelArgsByFfplay = new Map<string, string[]>()

// Asked once per ffplay binary. If ffplay cannot answer, the current option
// is used: an ffplay too broken to print its help will not play either, and
// the startup check reports why.
function playbackChannelArgs(ffplay: string): string[] {
  const cached = channelArgsByFfplay.get(ffplay)
  if (cached) return cached

  let help = ""
  try {
    help = execFileSync(ffplay, ["-hide_banner", "-h", `demuxer=${AUDIO_SAMPLE_FORMAT}`], {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "pipe"],
    })
  } catch (err) {
    console.error(`[audio] Could not read ffplay's demuxer options:`, (err as Error).message)
  }
  const args = channelArgsFromHelp(help)
  channelArgsByFfplay.set(ffplay, args)
  return args
}

/** ffplay's arguments for the raw PCM the server sends. Exported for tests. */
export function playbackArgs(ffplay: string = findFfplay()): string[] {
  return [
    "-hide_banner",
    "-loglevel", "error",
    "-nodisp",
    "-autoexit",
    "-fflags", "nobuffer",
    "-flags", "low_delay",
    "-f", AUDIO_SAMPLE_FORMAT,
    "-ar", String(AUDIO_SAMPLE_RATE),
    ...playbackChannelArgs(ffplay),
    "-i", "pipe:0",
  ]
}

let shuttingDown = false

/**
 * Refuses every audio process started from now on, for the server's shutdown:
 * a start tool still awaiting (a session restart, the free-space check) would
 * otherwise spawn ffmpeg or ffplay after the shutdown swept the running ones,
 * and that process would outlive the server.
 */
export function refuseNewAudioProcesses(): void {
  shuttingDown = true
}

function assertNotShuttingDown(): void {
  if (shuttingDown) {
    throw new Error("The server is shutting down")
  }
}

export function createPlaybackSink(serial: string): PlaybackSink {
  assertNotShuttingDown()
  const ffplay = findFfplay()
  const proc = spawn(ffplay, playbackArgs(ffplay))

  // A failed spawn (binary vanished between probeBinary and here, EACCES, …)
  // emits "error" and never "exit"; without a listener that exception is
  // uncaught. ready lets the caller report the failure instead of success.
  const ready = new Promise<void>((resolve, reject) => {
    proc.once("spawn", () => resolve())
    proc.once("error", reject)
  })
  proc.on("error", (err) => {
    console.error(`[audio] ffplay process error for ${serial}:`, err.message)
  })

  let stderrBuffer = Buffer.alloc(0)
  proc.stderr?.on("data", (data: Buffer) => {
    stderrBuffer = Buffer.concat([stderrBuffer, data])
    if (stderrBuffer.length > MAX_PLAYBACK_STDERR_BYTES) {
      stderrBuffer = stderrBuffer.subarray(stderrBuffer.length - MAX_PLAYBACK_STDERR_BYTES)
    }
    console.error(`[audio] ffplay stderr for ${serial}:`, data.toString().trim())
  })

  // ffplay exits non-zero when we kill it, which is what stopping the stream
  // does — only report an exit we did not ask for. Any such exit is a failure,
  // even with code 0: with -autoexit ffplay only ends cleanly at end of input,
  // and its input only ends when we stop it.
  let stopping = false
  let exitInfo: PlaybackExit | null = null

  const exited = new Promise<void>((resolve) => {
    proc.once("exit", (code, signal) => {
      exitInfo = { code, signal }
      if (!stopping) {
        console.error(
          `[audio] ffplay exited unexpectedly (${describePlaybackExit(exitInfo)}) for ${serial}`
        )
      }
      resolve()
    })
    // A spawn failure emits "error" and never "exit".
    proc.once("error", () => resolve())
  })

  const stdin = proc.stdin
  // A stalled ffplay makes stdin.write() return false; honouring that by
  // dropping audio until "drain" keeps a stuck child from growing the
  // in-process buffer without bound. The shared socket is never paused.
  let backpressured = false
  if (stdin) {
    stdin.on("drain", () => {
      backpressured = false
    })
    stdin.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EPIPE") {
        console.error(`[audio] ffplay stdin EPIPE for ${serial}`)
      } else {
        console.error(`[audio] ffplay stdin error for ${serial}:`, err.message)
      }
    })
  }

  return {
    id: "playback",
    process: proc,
    ready,
    exited,
    get exit() { return exitInfo },
    get stderr() { return stderrBuffer.toString("utf8") },
    write: (chunk: Buffer) => {
      if (backpressured) return
      if (stdin && !stdin.destroyed) {
        try {
          if (!stdin.write(chunk)) {
            backpressured = true
            console.error(`[audio] ffplay stdin backpressured for ${serial}; dropping audio until drain`)
          }
        } catch { /* EPIPE handled above */ }
      }
    },
    end: () => {
      stopping = true
      if (stdin && !stdin.destroyed) {
        stdin.end()
      }
      if (proc && !proc.killed) {
        proc.kill()
      }
    },
  }
}

function describePlaybackExit(exit: PlaybackExit): string {
  return exit.signal ? `signal ${exit.signal}` : `exit code ${exit.code}`
}

/**
 * Waits graceMs for a freshly spawned ffplay to fail. Returns why it exited,
 * or null if it is still running: ffplay rejects bad arguments and a missing
 * audio device right away, and reports nothing back once it is running, so
 * this is the only point where the tool can still say the stream failed.
 */
export async function playbackStartupFailure(
  sink: Pick<PlaybackSink, "exited" | "exit" | "stderr">,
  graceMs: number
): Promise<string | null> {
  let timer: NodeJS.Timeout | undefined
  await Promise.race([
    sink.exited,
    new Promise<void>((resolve) => { timer = setTimeout(resolve, graceMs) }),
  ])
  clearTimeout(timer)

  const exit = sink.exit
  if (!exit) return null
  const stderr = sink.stderr.trim()
  return `ffplay exited right after starting (${describePlaybackExit(exit)})` +
    (stderr ? `: ${stderr}` : "")
}

/**
 * Starts ffplay and feeds it the device's audio. The sink is attached before
 * the startup check: ffplay only opens the host's audio output once it has
 * read some input, so an idle ffplay would pass the check even with no usable
 * output. Throws, with nothing left attached or running, if ffplay cannot
 * start, the audio hub is gone, or ffplay exits within graceMs.
 */
export async function startPlayback(serial: string, graceMs: number): Promise<PlaybackSink> {
  const sink = createPlaybackSink(serial)
  try {
    await sink.ready
  } catch (err) {
    sink.end()
    throw new Error(`ffplay failed to start: ${(err as Error).message}`, { cause: err })
  }

  if (!attachAudioSink(serial, sink)) {
    sink.end()
    throw new Error(
      "The audio stream is not available for this device; the scrcpy audio hub is not running."
    )
  }

  const failure = await playbackStartupFailure(sink, graceMs)
  if (failure) {
    detachAudioSink(serial, sink.id)
    throw new Error(failure)
  }
  return sink
}

export interface RecordingSink extends AudioSink {
  outputPath: string
  format: "wav" | "opus"
  closed: Promise<void>
  killed: boolean
  /** Raw PCM bytes delivered to ffmpeg — the basis for the duration report. */
  pcmBytes: number
  /** Settles once ffmpeg has actually spawned; rejects if the spawn fails. */
  ready: Promise<void>
  /**
   * Terminal ffmpeg failure (process error, nonzero exit, or an unexpected
   * signal), or null when the encoder finished cleanly. The force-kill from
   * end() is not a failure — the container is still finalised on a best-effort
   * basis and `killed` reports it.
   */
  failure: string | null
}

/**
 * Describe an ffmpeg exit as a failure reason, or null when it finished
 * acceptably. A signal death reports code === null: the SIGKILL from end() is
 * expected — the container is finalised on a best-effort basis and `killed`
 * reports it — but any other signal (the OOM killer, SIGSEGV, an external
 * SIGTERM) leaves a truncated file that must not pass as a good recording.
 */
export function classifyFfmpegExit(
  code: number | null,
  signal: NodeJS.Signals | null,
  forceKilled: boolean
): string | null {
  if (signal !== null) {
    return forceKilled && signal === "SIGKILL" ? null : `ffmpeg terminated by ${signal}`
  }
  return code !== null && code !== 0 ? `ffmpeg exited with code ${code}` : null
}

interface EncoderSink extends AudioSink {
  outputPath: string
  closed: Promise<void>
  killed: boolean
  pcmBytes: number
  ready: Promise<void>
  failure: string | null
}

/**
 * Shared ffmpeg encoder process behind the recording and clip sinks: spawns
 * ffmpeg reading raw PCM from stdin, tracks readiness and closure, classifies
 * exits, and handles stdin EPIPE and backpressure. end() gives ffmpeg up to
 * 2 s to finalise the container, then force-kills.
 */
function createEncoderSink(
  serial: string,
  id: string,
  outputPath: string,
  encoderArgs: string[]
): EncoderSink {
  assertNotShuttingDown()
  const proc = spawn(findFfmpeg(), [
    "-hide_banner",
    "-loglevel", "error",
    "-nostats",
    "-f", AUDIO_SAMPLE_FORMAT,
    "-ar", String(AUDIO_SAMPLE_RATE),
    "-ac", String(AUDIO_CHANNELS),
    "-i", "pipe:0",
    ...encoderArgs,
    "-y", outputPath,
  ])

  let resolveClosed: (() => void) | null = null
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve
  })

  let finalised = false
  let killed = false
  let pcmBytes = 0
  let failure: string | null = null

  const settleClosed = () => {
    if (!finalised) {
      finalised = true
      resolveClosed?.()
    }
  }

  // A failed spawn emits "error" and may never emit "exit"; settle closed so
  // a stop call cannot hang waiting on a process that never ran, and let
  // ready reject so the start tool reports the failure.
  const ready = new Promise<void>((resolve, reject) => {
    proc.once("spawn", () => resolve())
    proc.once("error", reject)
  })
  proc.on("error", (err) => {
    console.error(`[audio] ffmpeg process error for ${serial}:`, err.message)
    failure ??= `ffmpeg process error: ${err.message}`
    settleClosed()
  })

  proc.stderr?.on("data", (data: Buffer) => {
    console.error(`[audio] ffmpeg stderr for ${serial}:`, data.toString().trim())
  })

  proc.on("exit", (code, signal) => {
    const reason = classifyFfmpegExit(code, signal, killed)
    if (reason) {
      console.error(`[audio] ${reason} for ${serial}`)
      failure ??= reason
    }
    settleClosed()
  })

  const stdin = proc.stdin
  // Same backpressure contract as the playback sink: drop audio while the
  // child is stalled rather than buffering unboundedly, and never pause the
  // shared socket. Dropped chunks are not counted toward the duration.
  let backpressured = false
  if (stdin) {
    stdin.on("drain", () => {
      backpressured = false
    })
    stdin.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EPIPE") {
        console.error(`[audio] ffmpeg stdin EPIPE for ${serial}`)
      } else {
        console.error(`[audio] ffmpeg stdin error for ${serial}:`, err.message)
      }
    })
  }

  return {
    id,
    outputPath,
    get killed() { return killed },
    get pcmBytes() { return pcmBytes },
    get failure() { return failure },
    closed,
    ready,
    write: (chunk: Buffer) => {
      if (backpressured) return
      if (stdin && !stdin.destroyed) {
        try {
          pcmBytes += chunk.length
          if (!stdin.write(chunk)) {
            backpressured = true
            console.error(`[audio] ffmpeg stdin backpressured for ${serial}; dropping audio until drain`)
          }
        } catch { /* EPIPE handled above */ }
      }
    },
    end: () => {
      if (finalised) return
      if (stdin && !stdin.destroyed) {
        stdin.end()
      }
      // Give ffmpeg up to 2 s to finalise the container, then force-kill.
      const killTimer = setTimeout(() => {
        if (!finalised && proc && !proc.killed) {
          killed = true
          proc.kill("SIGKILL")
        }
      }, 2000)
      proc.on("exit", () => {
        clearTimeout(killTimer)
      })
    },
  }
}

export function createRecordingSink(
  serial: string,
  outputPath: string,
  format: "wav" | "opus" = "wav"
): RecordingSink {
  const encoderArgs = format === "opus"
    ? ["-c:a", "libopus", "-b:a", "96k", "-f", "opus"]
    : ["-c:a", "pcm_s16le", "-f", "wav"]
  const sink = Object.assign(createEncoderSink(serial, "recording", outputPath, encoderArgs), { format })
  liveRecordings.add(sink)
  void sink.closed.then(() => liveRecordings.delete(sink))
  return sink
}

const liveRecordings = new Set<RecordingSink>()

/**
 * Ends every recording still being encoded and waits for ffmpeg to finish the
 * file (or for end() to kill it after 2 s), for the server's shutdown: an
 * encoder left running when the server exits outlives it. The files are kept.
 */
export async function finishAllRecordings(): Promise<void> {
  await Promise.allSettled(Array.from(liveRecordings, (sink) => {
    sink.end()
    return sink.closed
  }))
}

export interface ClipSink extends AudioSink {
  outputPath: string
  mimeType: "audio/ogg" | "audio/wav"
  format: "ogg" | "wav"
  closed: Promise<void>
  killed: boolean
  /** Raw PCM bytes delivered to ffmpeg — the basis for the duration report. */
  pcmBytes: number
  /** Settles once ffmpeg has actually spawned; rejects if the spawn fails. */
  ready: Promise<void>
  /** Terminal ffmpeg failure, or null when the encoder finished cleanly. */
  failure: string | null
  /** Read the encoded temp file and delete it; rejects if the file is empty or unreadable. */
  collect(): Promise<Buffer>
  /** End ffmpeg, wait for it to exit and delete the temp file. */
  discard(): Promise<void>
}

const liveClips = new Set<ClipSink>()

const libopusCache = new Map<string, boolean>()

/**
 * Probe whether the resolved ffmpeg binary includes the libopus encoder. Used
 * by createClipSink because opus-in-ogg is its default path (D9). The probe
 * blocks the event loop for as long as `ffmpeg -encoders` takes, and a
 * resolved binary's encoder list does not change at runtime, so the result
 * is cached per resolved path.
 */
export function ffmpegHasLibopus(): boolean {
  const ffmpegPath = probeBinary("ffmpeg")
  if (!ffmpegPath) return false
  const cached = libopusCache.get(ffmpegPath)
  if (cached !== undefined) return cached
  let result: boolean
  try {
    const output = execFileSync(ffmpegPath, ["-encoders"], {
      encoding: "utf8",
      timeout: 5000,
    })
    result = output.includes("libopus")
  } catch {
    result = false
  }
  libopusCache.set(ffmpegPath, result)
  return result
}

export function createClipSink(serial: string, forceFormat?: "ogg" | "wav"): ClipSink {
  // Before the libopus probe, which runs ffmpeg synchronously.
  assertNotShuttingDown()
  const hasLibopus = forceFormat === undefined ? ffmpegHasLibopus() : forceFormat === "ogg"
  const format: "ogg" | "wav" = hasLibopus ? "ogg" : "wav"
  const mimeType: "audio/ogg" | "audio/wav" = format === "ogg" ? "audio/ogg" : "audio/wav"
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-")
  const outputPath = path.join(
    os.tmpdir(), `scrcpy-mcp-audio-clip-${serialForFileName(serial)}-${timestamp}.${format}`
  )

  const encoderArgs = format === "ogg"
    ? ["-c:a", "libopus", "-b:a", "48k"]
    : ["-c:a", "pcm_s16le"]

  const sink = createEncoderSink(serial, "clip", outputPath, encoderArgs)
  const removeFile = async (): Promise<void> => {
    await fs.promises.unlink(outputPath).catch(() => {})
    liveClips.delete(clip)
  }
  const clip: ClipSink = Object.assign(sink, {
    mimeType,
    format,
    collect: async (): Promise<Buffer> => {
      await sink.closed
      let buf: Buffer
      try {
        buf = await fs.promises.readFile(outputPath)
      } catch (err) {
        await removeFile()
        throw err
      }
      await removeFile()
      if (buf.length === 0) {
        throw new Error("Audio capture produced an empty clip")
      }
      return buf
    },
    discard: async (): Promise<void> => {
      sink.end()
      await sink.closed
      await removeFile()
    },
  })
  liveClips.add(clip)
  return clip
}

/**
 * Ends every clip capture still in progress and deletes its temp file, for the
 * server's shutdown: process.exit() would otherwise leave the recorded audio
 * in the temp directory.
 */
export async function discardAllClips(): Promise<void> {
  await Promise.allSettled(Array.from(liveClips, (clip) => clip.discard()))
}

export function pcmDurationSeconds(pcmBytes: number): number {
  const bytesPerSecond = AUDIO_SAMPLE_RATE * AUDIO_CHANNELS * AUDIO_BYTES_PER_SAMPLE
  return bytesPerSecond === 0 ? 0 : pcmBytes / bytesPerSecond
}

export function defaultRecordingPath(format: "wav" | "opus" = "wav"): string {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-")
  return path.join(process.cwd(), `scrcpy-mcp-audio-${timestamp}.${format}`)
}
