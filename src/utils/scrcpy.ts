import { spawn, execFileSync, ChildProcess } from "child_process"
import * as net from "net"
import * as path from "path"
import { StringDecoder } from "string_decoder"
import * as fs from "fs"
import { execAdb, execAdbShell, resolveSerial, getScreenSize, isNetworkTransport } from "./adb.js"
import { findFfmpeg } from "./ffmpeg.js"
import { launcherEnabled, pushLauncher } from "./launcher.js"
import { createSpsScanner, FrameSize } from "./h264.js"
import { createPacketReader, PacketLayout } from "./packets.js"
import {
  ADB_PATH,
  SCRCPY_SERVER_PATH_LOCAL,
  SCRCPY_SERVER_VERSION,
  SCRCPY_LAUNCHER_PATH_LOCAL,
  SCRCPY_LAUNCHER_CLASS,
  SCRCPY_LAUNCHER_ARGS_ENV,
  ACTION_DOWN,
  ACTION_UP,
  CONTROL_MSG_TYPE_INJECT_KEYCODE,
  CONTROL_MSG_TYPE_INJECT_TEXT,
  CONTROL_MSG_TYPE_INJECT_TOUCH_EVENT,
  CONTROL_MSG_TYPE_INJECT_SCROLL_EVENT,
  CONTROL_MSG_TYPE_SET_DISPLAY_POWER,
  CONTROL_MSG_TYPE_EXPAND_NOTIFICATION_PANEL,
  CONTROL_MSG_TYPE_EXPAND_SETTINGS_PANEL,
  CONTROL_MSG_TYPE_COLLAPSE_PANELS,
  CONTROL_MSG_TYPE_GET_CLIPBOARD,
  CONTROL_MSG_TYPE_SET_CLIPBOARD,
  CONTROL_MSG_TYPE_ROTATE_DEVICE,
  CONTROL_MSG_TYPE_START_APP,
  DISPLAY_POWER_MODE_OFF,
  DISPLAY_POWER_MODE_ON,
  TEXT_MAX_LENGTH,
  MAX_JPEG_BUFFER_SIZE,
  JPEG_SOI,
  JPEG_EOI,
  DEVICE_MSG_TYPE_CLIPBOARD,
  DEVICE_MSG_TYPE_ACK_CLIPBOARD,
  DEVICE_MSG_ACK_CLIPBOARD_SIZE,
  MAX_CLIPBOARD_BYTES,
  SCRCPY_CLIPBOARD_TEXT_MAX_BYTES,
  CLIPBOARD_COPY_KEY_NONE,
  DEVICE_META_SIZE,
  DEVICE_NAME_OFFSET,
  VIDEO_WIDTH_OFFSET,
  VIDEO_HEIGHT_OFFSET,
  V4_DEVICE_META_SIZE,
  V4_VIDEO_WIDTH_OFFSET,
  V4_VIDEO_HEIGHT_OFFSET,
  AUDIO_HEADER_SIZE,
  AUDIO_CODEC_ID_RAW,
  AUDIO_CODEC_ID_OPUS,
  AUDIO_CODEC_ID_AAC,
  AUDIO_CODEC_ID_FLAC,
  AUDIO_STREAM_DISABLED,
  AUDIO_STREAM_CONFIG_ERROR,
  AUDIO_HEADER_TIMEOUT_MS,
} from "./constants.js"
import {
  startAudioHub,
  stopAudioHub,
  listAudioUsers,
  type AudioSinkKind,
} from "./audio.js"

export function serializeInjectKeycode(
  action: number,
  keycode: number,
  repeat = 0,
  metaState = 0
): Buffer {
  const buffer = Buffer.alloc(14)
  let offset = 0
  buffer.writeUInt8(CONTROL_MSG_TYPE_INJECT_KEYCODE, offset++)
  buffer.writeUInt8(action, offset++)
  buffer.writeInt32BE(keycode, offset)
  offset += 4
  buffer.writeInt32BE(repeat, offset)
  offset += 4
  buffer.writeInt32BE(metaState, offset)
  return buffer
}

export function serializeInjectText(text: string): Buffer {
  const textBytes = Buffer.from(text, "utf8")
  if (textBytes.length > TEXT_MAX_LENGTH) {
    throw new Error(`Text too long: ${textBytes.length} bytes (max ${TEXT_MAX_LENGTH})`)
  }
  const buffer = Buffer.alloc(5 + textBytes.length)
  let offset = 0
  buffer.writeUInt8(CONTROL_MSG_TYPE_INJECT_TEXT, offset++)
  buffer.writeUInt32BE(textBytes.length, offset)
  offset += 4
  textBytes.copy(buffer, offset)
  return buffer
}

const floatToU16FP = (f: number): number => {
  f = Math.max(0, Math.min(f, 1))
  const u = Math.round(f * 65536)
  return Math.min(u, 0xffff)
}

const floatToI16FP = (f: number): number => {
  f = Math.max(-1, Math.min(f, 1))
  const i = Math.round(f * 32768)
  return Math.max(-0x8000, Math.min(i, 0x7fff))
}

export function serializeInjectTouchEvent(
  action: number,
  pointerId: bigint,
  x: number,
  y: number,
  screenWidth: number,
  screenHeight: number,
  pressure: number,
  buttons = 0,
  actionButton = 0
): Buffer {
  const buffer = Buffer.alloc(32)
  buffer.writeUInt8(CONTROL_MSG_TYPE_INJECT_TOUCH_EVENT, 0)
  buffer.writeUInt8(action, 1)
  buffer.writeBigUInt64BE(BigInt.asUintN(64, pointerId), 2)
  buffer.writeInt32BE(x, 10)
  buffer.writeInt32BE(y, 14)
  buffer.writeUInt16BE(screenWidth, 18)
  buffer.writeUInt16BE(screenHeight, 20)
  buffer.writeUInt16BE(floatToU16FP(pressure), 22)
  buffer.writeUInt32BE(actionButton, 24)
  buffer.writeUInt32BE(buttons, 28)
  return buffer
}

/**
 * The most wheel notches a scroll message can carry each way, which is also what
 * its amounts are divided by on the wire. Servers from 3.3.1 on multiply the
 * value they read by 16; earlier ones take it as it is. Sending one kind of
 * server the other's scale makes one notch arrive as 16, or as a sixteenth.
 */
export function scrollRange(version: string): number {
  return isVersionAtLeast(version, 3, 3, 1) ? 16 : 1
}

/** hScroll and vScroll are in wheel notches; `range` is the server's scrollRange(). */
export function serializeInjectScrollEvent(
  x: number,
  y: number,
  screenWidth: number,
  screenHeight: number,
  hScroll: number,
  vScroll: number,
  range: number,
  buttons = 0
): Buffer {
  const buffer = Buffer.alloc(21)
  buffer.writeUInt8(CONTROL_MSG_TYPE_INJECT_SCROLL_EVENT, 0)
  buffer.writeInt32BE(x, 1)
  buffer.writeInt32BE(y, 5)
  buffer.writeUInt16BE(screenWidth, 9)
  buffer.writeUInt16BE(screenHeight, 11)
  const hNorm = Math.max(-1, Math.min(hScroll / range, 1))
  const vNorm = Math.max(-1, Math.min(vScroll / range, 1))
  buffer.writeInt16BE(floatToI16FP(hNorm), 13)
  buffer.writeInt16BE(floatToI16FP(vNorm), 15)
  buffer.writeUInt32BE(buttons, 17)
  return buffer
}

export function serializeSetDisplayPower(on: boolean): Buffer {
  const buffer = Buffer.alloc(2)
  buffer.writeUInt8(CONTROL_MSG_TYPE_SET_DISPLAY_POWER, 0)
  buffer.writeUInt8(on ? DISPLAY_POWER_MODE_ON : DISPLAY_POWER_MODE_OFF, 1)
  return buffer
}

export function serializeExpandNotificationPanel(): Buffer {
  return Buffer.from([CONTROL_MSG_TYPE_EXPAND_NOTIFICATION_PANEL])
}

export function serializeExpandSettingsPanel(): Buffer {
  return Buffer.from([CONTROL_MSG_TYPE_EXPAND_SETTINGS_PANEL])
}

export function serializeCollapsePanels(): Buffer {
  return Buffer.from([CONTROL_MSG_TYPE_COLLAPSE_PANELS])
}



export function serializeGetClipboard(copyKey = CLIPBOARD_COPY_KEY_NONE): Buffer {
  const buffer = Buffer.alloc(2)
  buffer.writeUInt8(CONTROL_MSG_TYPE_GET_CLIPBOARD, 0)
  buffer.writeUInt8(copyKey, 1)
  return buffer
}

export function serializeSetClipboard(
  sequence: bigint,
  text: string,
  paste = false
): Buffer {
  const textBytes = Buffer.from(text, "utf8")
  const buffer = Buffer.alloc(14 + textBytes.length)
  buffer.writeUInt8(CONTROL_MSG_TYPE_SET_CLIPBOARD, 0)
  buffer.writeBigUInt64BE(sequence, 1)
  buffer.writeUInt8(paste ? 1 : 0, 9)
  buffer.writeUInt32BE(textBytes.length, 10)
  textBytes.copy(buffer, 14)
  return buffer
}

export function serializeRotateDevice(): Buffer {
  return Buffer.from([CONTROL_MSG_TYPE_ROTATE_DEVICE])
}

export function serializeStartApp(packageName: string): Buffer {
  const nameBytes = Buffer.from(packageName, "utf8")
  if (nameBytes.length > 255) {
    throw new Error(`Package name too long: ${nameBytes.length} bytes (max 255)`)
  }
  const buffer = Buffer.alloc(2 + nameBytes.length)
  buffer.writeUInt8(CONTROL_MSG_TYPE_START_APP, 0)
  buffer.writeUInt8(nameBytes.length, 1)
  nameBytes.copy(buffer, 2)
  return buffer
}

export function sendControlMessage(serial: string, message: Buffer): void {
  const session = getSession(serial)
  if (!session || !session.controlSocket || session.controlSocket.destroyed) {
    throw new Error(`No active scrcpy session for device ${serial}`)
  }
  session.controlSocket.write(message)
  if (changesScreen(message)) noteInput(session, Date.now())
}

/**
 * Note an input that can change the screen. A flag, not a comparison of
 * timestamps, says whether a frame has arrived since: a frame and an input in
 * the same millisecond would otherwise be in no known order. Exported for tests.
 */
export function noteInput(
  session: Pick<ScrcpySession, "lastInputAt" | "awaitingFrame">,
  now: number
): void {
  session.lastInputAt = now
  session.awaitingFrame = true
}

/**
 * Whether a control message can change the screen: everything but clipboard
 * reads and clipboard writes that do not paste. Exported for tests.
 */
export function changesScreen(message: Buffer): boolean {
  const type = message[0]
  if (type === CONTROL_MSG_TYPE_GET_CLIPBOARD) return false
  // serializeSetClipboard puts the paste flag at byte 9.
  if (type === CONTROL_MSG_TYPE_SET_CLIPBOARD) return message[9] === 1
  return true
}

// Screenshots are taken from the last decoded frame, which is returned at
// once. After an input the device needs a moment to redraw, so a screenshot
// taken right after it would show the screen from before. Measured on a
// Galaxy A04e: a tap shows its first change after about 150 ms, a Settings row
// pauses up to about 340 ms between its press feedback and the page change,
// and the whole change can take 1.8 s. Turning on dark mode paused 437 ms
// between the press feedback and the theme change, so the quiet time is
// 600 ms. While the screen is being redrawn frames arrive 33 ms apart (about
// 66 ms while an app starts); when it is still, the encoder only sends a
// frame about every 100 ms while it refines the image, then none. Over Wi-Fi
// the first frame after an input can take over 600 ms to arrive, so with
// video the screen is never taken as settled before a frame has arrived since
// the input.
//
// Over Wi-Fi that is not enough: frames of the screen from before the input
// keep arriving in bursts after it, and the change itself showed up to 1.45 s
// after a Home press (A04e, 5 trials). A burst of old frames counted as the
// input's first effect, and the screen was taken as settled 600 ms after it,
// before the change arrived (1 trial in 5). On a network transport the quiet
// time is 1 s and the cap 3 s: then all 5 trials, and 15 more on the device,
// gave the new screen.
export interface SettleTiming {
  quietMs: number
  maxMs: number
}

export const USB_SETTLE: SettleTiming = { quietMs: 600, maxMs: 2000 }
export const NETWORK_SETTLE: SettleTiming = { quietMs: 1000, maxMs: 3000 }
const BUSY_FRAME_GAP_MS = 80

/** The settle timing for a session's transport. Exported for tests. */
export function settleTiming(session: Pick<ScrcpySession, "networkTransport">): SettleTiming {
  return session.networkTransport ? NETWORK_SETTLE : USB_SETTLE
}

/**
 * The longest gap between two frames that still means the screen is being
 * redrawn. A low max_fps spaces even an animation's frames out (200 ms at
 * 5 fps), past the encoder's refinement frames: then every frame counts as
 * busy, so screenshots wait for the frames to stop (or the 2 s cap) instead of
 * returning in the middle of an animation. Exported for tests.
 */
export function busyFrameGap(maxFps?: number): number {
  if (!maxFps || maxFps <= 0) return BUSY_FRAME_GAP_MS
  return Math.max(BUSY_FRAME_GAP_MS, Math.ceil(1500 / maxFps))
}

/**
 * Note a decoded frame's arrival, to tell when the screen is being redrawn.
 * The first frame after an input counts as busy too: it is the first sign of
 * the input's effect, however late it arrives. Exported for tests.
 */
export function recordFrameTiming(
  session: Pick<ScrcpySession, "lastFrameAt" | "lastBusyFrameAt" | "awaitingFrame">,
  now: number,
  busyGapMs = BUSY_FRAME_GAP_MS
): void {
  const closeBehind = session.lastFrameAt !== undefined && now - session.lastFrameAt <= busyGapMs
  if (closeBehind || session.awaitingFrame) {
    session.lastBusyFrameAt = now
  }
  if (session.awaitingFrame) session.awaitingFrame = false
  session.lastFrameAt = now
}

/**
 * How long to wait before the screen can be taken as settled after the last
 * input: timing.quietMs after the input or the last busy frame since it,
 * whichever is later, and never more than timing.maxMs after the input (a
 * video or an animation never settles). With video, not before a frame has
 * arrived since the input. 0 when there is nothing to wait for. Exported for
 * tests.
 */
export function settleDelay(
  session: Pick<ScrcpySession, "lastInputAt" | "lastBusyFrameAt" | "awaitingFrame" | "videoAvailable">,
  now: number,
  timing: SettleTiming = USB_SETTLE
): number {
  const input = session.lastInputAt
  if (input === undefined) return 0
  const limit = input + timing.maxMs
  if (session.videoAvailable === true && session.awaitingFrame) {
    return Math.max(0, limit - now)
  }
  const busy = session.lastBusyFrameAt !== undefined && session.lastBusyFrameAt > input
    ? session.lastBusyFrameAt
    : input
  const readyAt = Math.min(busy + timing.quietMs, limit)
  return Math.max(0, readyAt - now)
}

/** Wait until the screen has settled after the last input (see settleDelay). Returns ms waited. */
export async function waitForScreenToSettle(serial: string): Promise<number> {
  const start = Date.now()
  for (;;) {
    const session = sessions.get(serial)
    if (!session) break
    const delay = settleDelay(session, Date.now(), settleTiming(session))
    if (delay <= 0) break
    await new Promise((resolve) => setTimeout(resolve, Math.min(delay, 50)))
  }
  return Date.now() - start
}

/**
 * Wait for the session's frames to change size (the device rotated), up to
 * timeoutMs. Resolves with the new size once its first frame is decoded, or
 * null if it does not change in time.
 */
export function waitForFrameSizeChange(
  serial: string,
  timeoutMs: number
): Promise<FrameSize | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      remove()
      resolve(null)
    }, timeoutMs)
    const remove = onFrameSizeChange((changed, size) => {
      if (changed !== serial) return
      clearTimeout(timer)
      remove()
      resolve(size)
    })
  })
}

let clipboardSequence = BigInt(0)

function getNextClipboardSequence(): bigint {
  clipboardSequence = clipboardSequence + BigInt(1)
  return clipboardSequence
}

/**
 * Whether clipboard text from the scrcpy server may have been cut at its size
 * limit. The server truncates to SCRCPY_CLIPBOARD_TEXT_MAX_BYTES, backing off
 * up to 3 bytes to a character boundary, and says nothing: text that long may
 * be complete, or the start of something longer. Exported for tests.
 */
export function clipboardMayBeTruncated(text: string): boolean {
  return Buffer.byteLength(text, "utf8") >= SCRCPY_CLIPBOARD_TEXT_MAX_BYTES - 3
}

// An app writes the clipboard a moment after the tap on its Copy button:
// 240-490 ms later in Samsung Internet on a Galaxy A04e. A read sent right
// after the tap got the clipboard from before it, or, when that was empty, no
// answer at all: the server answers GET_CLIPBOARD only when the clipboard
// holds text. So a read waits until CLIPBOARD_AFTER_INPUT_MS after the last
// input, and the request is sent again every CLIPBOARD_RESEND_MS until an
// answer comes.
const CLIPBOARD_AFTER_INPUT_MS = 1000
const CLIPBOARD_RESEND_MS = 500

/** How long a clipboard read waits before asking, after the last input. Exported for tests. */
export function clipboardReadDelay(lastInputAt: number | undefined, now: number): number {
  if (lastInputAt === undefined) return 0
  return Math.max(0, lastInputAt + CLIPBOARD_AFTER_INPUT_MS - now)
}

export async function getClipboardViaScrcpy(
  serial: string,
  timeout = 5000
): Promise<string | null> {
  const active = (): ScrcpySession => {
    const session = getSession(serial)
    if (!session || !session.controlSocket || session.controlSocket.destroyed) {
      throw new Error(`No active scrcpy session for device ${serial}`)
    }
    return session
  }

  // An input sent during the wait moves the deadline; a session restarted
  // during it is the one the request goes to, so the reply is read from it.
  let delay = clipboardReadDelay(active().lastInputAt, Date.now())
  while (delay > 0) {
    await new Promise((resolve) => setTimeout(resolve, delay))
    delay = clipboardReadDelay(active().lastInputAt, Date.now())
  }
  const session = active()

  session.clipboardContent = null

  const msg = serializeGetClipboard(CLIPBOARD_COPY_KEY_NONE)
  const startTime = Date.now()
  let nextSend = 0
  while (Date.now() - startTime < timeout) {
    if (session.clipboardContent !== null) {
      return session.clipboardContent
    }
    if (Date.now() - startTime >= nextSend) {
      sendControlMessage(serial, msg)
      nextSend += CLIPBOARD_RESEND_MS
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }

  return null
}

export async function setClipboardViaScrcpy(
  serial: string,
  text: string,
  paste = false
): Promise<void> {
  const session = getSession(serial)
  if (!session || !session.controlSocket || session.controlSocket.destroyed) {
    throw new Error(`No active scrcpy session for device ${serial}`)
  }

  const sequence = getNextClipboardSequence()
  const msg = serializeSetClipboard(sequence, text, paste)
  sendControlMessage(serial, msg)
}

export async function startAppViaScrcpy(
  serial: string,
  packageName: string
): Promise<void> {
  const session = getSession(serial)
  if (!session || !session.controlSocket || session.controlSocket.destroyed) {
    throw new Error(`No active scrcpy session for device ${serial}`)
  }

  const version = detectScrcpyVersion()
  if (!isVersionAtLeast(version, 3, 0, 0)) {
    throw new Error(`START_APP requires scrcpy 3.0 or newer (server version ${version})`)
  }

  const msg = serializeStartApp(packageName)
  sendControlMessage(serial, msg)
}

export async function keyEventViaScrcpy(serial: string, keycode: number): Promise<void> {
  sendControlMessage(serial, serializeInjectKeycode(ACTION_DOWN, keycode))
  await new Promise<void>((resolve) => setTimeout(resolve, 10))
  sendControlMessage(serial, serializeInjectKeycode(ACTION_UP, keycode))
}

export type AudioSourceName =
  | "output" | "playback" | "mic" | "mic-unprocessed" | "mic-camcorder"
  | "mic-voice-recognition" | "mic-voice-communication"
  | "voice-call" | "voice-call-uplink" | "voice-call-downlink"
  | "voice-performance"

export interface ScrcpySessionOptions {
  maxSize?: number
  maxFps?: number
  videoBitRate?: number
  /** Opt-in: `output` (the default source) MUTES the device while capturing. */
  audio?: boolean
  audioSource?: AudioSourceName
  /** Keep device playback audible with `playback`. Android 13+ only. */
  audioDup?: boolean
  /**
   * Keep the device on for as long as the session lasts — scrcpy's
   * `--stay-awake`. Only takes effect while the device is plugged in; the
   * original setting is restored when the session ends.
   */
  stayAwake?: boolean
  /**
   * Screen-off timeout in seconds to apply for the lifetime of the session —
   * scrcpy's `--screen-off-timeout`. Unlike `stayAwake` this does not depend
   * on the device being plugged in. Needs scrcpy 2.5+; the original timeout is
   * restored when the session ends.
   */
  screenOffTimeout?: number
}

export interface ScrcpySession {
  serial: string
  scid: number
  /** The host TCP forwarding adb allocated for this session, cleared when removed. */
  port: number | null
  controlSocket: net.Socket | null
  videoSocket: net.Socket | null
  audioSocket: net.Socket | null
  videoProcess: ChildProcess | null
  frameBuffer: Buffer | null
  // Native device resolution in the display's current orientation (the
  // `wm size` pair, swapped while the device is rotated). This is the
  // coordinate space callers use — it matches ui_dump / ui_find_element bounds
  // and `input tap`. The orientation comes from the video frame, so a session
  // without video keeps the natural-orientation size.
  screenSize: FrameSize
  // The scrcpy encoder/video frame size (downscaled by max_size), which
  // follows the device's rotation. The scrcpy touch protocol requires the
  // touch message's screenSize to EXACTLY equal this; otherwise the server's
  // PositionMapper silently discards the event. Input helpers scale native
  // coords into this space before sending.
  frameSize: FrameSize
  // False when the scrcpy video stream could not be established (e.g. the
  // device/emulator has no usable h264 encoder, so device metadata never
  // arrived). The session is still usable for control (input/clipboard/etc.)
  // via the control socket; screenshots fall back to `adb screencap`.
  videoAvailable: boolean
  /** False when audio was requested but the device refused it. Session stays usable. */
  audioAvailable: boolean
  audioCodec: "raw" | null
  clipboardContent: string | null
  /** The options this session was started with, so restarts can preserve them. */
  options: ScrcpySessionOptions
  /**
   * When the last message that can change the screen was sent, or the first
   * frame after a rotation arrived (ms epoch).
   */
  lastInputAt?: number
  /** When the last decoded frame arrived (ms epoch). */
  lastFrameAt?: number
  /** An input was sent and no frame has arrived since. */
  awaitingFrame?: boolean
  /** When the last frame arrived close behind another one: the screen was being redrawn. */
  lastBusyFrameAt?: number
  /** The device is reached over the network (adb Wi-Fi), not USB. */
  networkTransport?: boolean
}

const sessions: Map<string, ScrcpySession> = new Map()

export function getSession(serial: string): ScrcpySession | undefined {
  return sessions.get(serial)
}

export function hasActiveSession(serial: string): boolean {
  const session = sessions.get(serial)
  return session !== undefined && session.controlSocket !== null && !session.controlSocket.destroyed
}

export function getLatestFrame(serial: string): Buffer | null {
  const session = sessions.get(serial)
  return session?.frameBuffer ?? null
}

// `wm size` reports the display in its natural orientation whatever the current
// rotation, while the video frame follows the rotation. max_size preserves the
// aspect ratio, so the frame's orientation says which way round the native
// size currently is. Exported for tests.
export function orientToFrame(native: FrameSize, frame: FrameSize): FrameSize {
  if (isLandscape(native) === isLandscape(frame)) return native
  return { width: native.height, height: native.width }
}

function isLandscape(size: FrameSize): boolean {
  return size.width > size.height
}

// The server restarts its encoder at a new size when the device rotates, and
// from then on drops every touch that still carries the old frame size. With
// scrcpy 3.x the only sign of this in the stream is the new SPS (4.x also sends
// a session packet, but the SPS is what both versions are watched by). The
// first SPS normally only sets the baseline: the size in the stream header is
// what the server maps against, so it stays authoritative until the stream
// actually changes. The exception is a first SPS turned the
// other way from the header. scrcpy 3.x writes its header once, so a rotation
// between the header and the first encoded frame leaves the header stale, and
// the SPS is then the only record of the size the server really uses.
// onChange, when given, gets each change with the stream from the new SPS on.
// Exported for tests.
export function trackFrameSize(
  session: Pick<ScrcpySession, "serial" | "screenSize" | "frameSize">,
  onChange?: (size: FrameSize, fromSps: Buffer) => void
): (chunk: Buffer) => void {
  let streamSize: FrameSize | null = null

  return createSpsScanner((size, fromSps) => {
    const changed = streamSize === null
      ? isLandscape(size) !== isLandscape(session.frameSize)
      : streamSize.width !== size.width || streamSize.height !== size.height
    streamSize = size
    if (!changed) return

    session.frameSize = size
    session.screenSize = orientToFrame(session.screenSize, size)
    console.error(
      `[scrcpy] [${session.serial}] Frame size changed to ${size.width}x${size.height}, ` +
        `native size ${session.screenSize.width}x${session.screenSize.height}`
    )
    onChange?.(size, fromSps)
  })
}

/**
 * Start an ffmpeg that decodes the H.264 stream into the JPEG frames behind
 * screenshots and the MJPEG stream. onFrame runs for every frame; onEnd when
 * it cannot start or exits with an error. A decoder that has been replaced
 * (session.videoProcess no longer points at it) is ignored from then on.
 */
function spawnDecoder(
  session: ScrcpySession,
  onFrame: () => void,
  onEnd: () => void
): ChildProcess {
  const ffmpeg = spawn(findFfmpeg(), [
    // Keep stderr to genuine errors only: drop the startup banner, the
    // input/output/stream-mapping dump, warnings, and the repeating
    // "frame= …" progress lines. Real decode/encode errors still surface.
    "-hide_banner",
    "-loglevel", "error",
    "-nostats",
    "-probesize", "1024",
    "-flags", "low_delay",
    "-f", "h264",
    "-i", "pipe:0",
    // The JPEG encoder's frame threads hold one frame back, which shows as
    // lag whenever the screen changes and then goes quiet.
    "-threads", "1",
    "-f", "image2pipe",
    "-vcodec", "mjpeg",
    "-q:v", "5",
    "-flush_packets", "1",
    "pipe:1",
  ])

  let jpegBuffer = Buffer.alloc(0)

  ffmpeg.stdout?.on("data", (chunk: Buffer) => {
    // A replaced decoder can still flush frames of the old size.
    if (session.videoProcess !== ffmpeg) return
    jpegBuffer = Buffer.concat([jpegBuffer, chunk])

    if (jpegBuffer.length > MAX_JPEG_BUFFER_SIZE) {
      console.error(`[scrcpy] [${session.serial}] JPEG buffer exceeded max size, resetting`)
      jpegBuffer = Buffer.alloc(0)
      return
    }

    let soiIdx = -1
    for (let i = 0; i < jpegBuffer.length - 1; i++) {
      if (jpegBuffer.readUInt16BE(i) === JPEG_SOI) {
        soiIdx = i
        break
      }
    }
    
    if (soiIdx === -1) {
      return
    }
    
    if (soiIdx > 0) {
      jpegBuffer = jpegBuffer.subarray(soiIdx)
    }
    
    while (jpegBuffer.length > 4) {
      let eoiIdx = -1
      for (let i = 2; i < jpegBuffer.length - 1; i++) {
        if (jpegBuffer.readUInt16BE(i) === JPEG_EOI) {
          eoiIdx = i
          break
        }
      }
      
      if (eoiIdx === -1) {
        break
      }
      
      const frame = jpegBuffer.subarray(0, eoiIdx + 2)
      session.frameBuffer = Buffer.from(frame)
      jpegBuffer = jpegBuffer.subarray(eoiIdx + 2)

      onFrame()
    }
  })

  ffmpeg.stderr?.on("data", (data: Buffer) => {
    // Once its input is closed, ffmpeg complains about the last access unit
    // delimiter, which no frame follows. Nothing is lost then.
    const stdin = ffmpeg.stdin
    if (stdin && (stdin.destroyed || stdin.writableEnded)) return
    console.error(`[scrcpy] [${session.serial}] ffmpeg stderr: ${data.toString().trim()}`)
  })

  // When ffmpeg dies (e.g. missing binary, decode error) we deliberately do
  // NOT tear down the video socket. The socket's "data" handler keeps draining
  // bytes (discarding them once ffmpeg is gone), which keeps the scrcpy server
  // alive so the control socket — and therefore input tools like tap/text/key —
  // continue to work. Only screenshots/video are lost.
  ffmpeg.on("error", (err: Error) => {
    console.error(`[scrcpy] ffmpeg error for ${session.serial}:`, err.message)
    if (session.videoProcess !== ffmpeg) return
    session.frameBuffer = null
    session.videoProcess = null
    onEnd()
  })

  ffmpeg.on("exit", (code: number | null) => {
    // stopSession and a restart detach the decoder before stopping it; its
    // exit (an error code, since closing the input cuts the stream short) is
    // then expected.
    if (session.videoProcess !== ffmpeg) return
    session.videoProcess = null
    if (code !== 0 && code !== null) {
      console.error(`[scrcpy] ffmpeg exited with code ${code} for ${session.serial}`)
      session.frameBuffer = null
      onEnd()
    }
  })

  ffmpeg.stdin?.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EPIPE") {
      console.error(`[scrcpy] ffmpeg stdin EPIPE for ${session.serial}`)
    } else {
      console.error(`[scrcpy] ffmpeg stdin error for ${session.serial}:`, err.message)
    }
  })

  return ffmpeg
}

type FrameSizeListener = (serial: string, size: FrameSize) => void
const frameSizeListeners = new Set<FrameSizeListener>()

/**
 * Be told when a session's frames change size (the device rotated), once the
 * first frame at the new size is available. Returns a function that removes
 * the listener.
 */
export function onFrameSizeChange(listener: FrameSizeListener): () => void {
  frameSizeListeners.add(listener)
  return () => frameSizeListeners.delete(listener)
}

// An H.264 access unit delimiter. ffmpeg's raw H.264 reader only knows a frame
// has ended when the next one starts, so one is written after every frame: it
// starts the next access unit at once, and the frame is decoded on arrival
// rather than when the screen next changes.
const ACCESS_UNIT_DELIMITER = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x09, 0xf0])

// The packet layout of a server version's framed streams.
export function packetLayout(version: string): PacketLayout {
  return isVersionAtLeast(version, 4, 0, 0) ? "v4" : "v3"
}

function writeToDecoder(decoder: ChildProcess | null, data: Buffer): void {
  if (!decoder?.stdin || decoder.stdin.destroyed) return
  try { decoder.stdin.write(data) } catch { /* EPIPE handled in spawnDecoder */ }
}

function startVideoStream(
  session: ScrcpySession,
  videoSocket: net.Socket,
  layout: PacketLayout,
  initialData?: Buffer
): Promise<void> {
  let firstFrameReceived = false
  let resolveFirstFrame: (() => void) | null = null

  const firstFramePromise = new Promise<void>((resolve) => {
    resolveFirstFrame = resolve
  })

  // Resolved, not rejected, when no frame comes: the session is still usable
  // for input and other non-vision tools.
  const markReady = (): void => {
    if (firstFrameReceived) return
    firstFrameReceived = true
    clearTimeout(firstFrameTimeout)
    resolveFirstFrame?.()
  }

  // Timeout: if no frame arrives within 10 seconds, resolve anyway
  const firstFrameTimeout = setTimeout(() => {
    if (!firstFrameReceived) {
      const msg = `[scrcpy] [${session.serial}] Timeout waiting for` +
        ` first video frame, proceeding without it`
      console.error(msg)
      markReady()
    }
  }, 10000)

  // The first frame also means the scrcpy server's PositionMapper (set via
  // onNewVirtualDisplay) is initialized, so touch events sent from now on are
  // not silently discarded for a size mismatch.
  // The size a restarted decoder's frames have, until its first frame tells
  // the listeners.
  let resizedTo: FrameSize | null = null
  const busyGap = busyFrameGap(session.options.maxFps)
  const onFrame = (): void => {
    const now = Date.now()
    recordFrameTiming(session, now, busyGap)
    if (resizedTo) {
      const size = resizedTo
      resizedTo = null
      // The first frame at the new size still shows the rotation animation:
      // let screenshots wait for it to settle as after an input. This frame
      // has arrived, so no further one is awaited.
      session.lastInputAt = now
      for (const listener of frameSizeListeners) {
        try {
          listener(session.serial, size)
        } catch (error) {
          console.error(`[scrcpy] [${session.serial}] frame size listener failed:`, (error as Error).message)
        }
      }
    }
    if (firstFrameReceived) return
    console.error(`[scrcpy] [${session.serial}] First video frame received, session fully ready`)
    markReady()
  }

  session.videoProcess = spawnDecoder(session, onFrame, markReady)
  session.videoSocket = videoSocket

  // On rotation the server restarts its encoder at the new size. ffmpeg cannot
  // change the size of the JPEGs it encodes mid-stream, so it would squash
  // every later frame into the first size. A new decoder is started at the new
  // SPS instead. Runs on every chunk whether or not a decoder is alive: input
  // keeps working without one, and it needs the current frame size to do so.
  const change: { fromSps: Buffer | null; size: FrameSize | null } = { fromSps: null, size: null }
  const scanFrameSize = trackFrameSize(session, (size, fromSps) => {
    change.fromSps = fromSps
    change.size = size
  })

  const restartDecoder = (fromSps: Buffer, size: FrameSize): void => {
    const previous = session.videoProcess
    if (!previous) return
    resizedTo = size
    // Until the new decoder's first frame, screenshots fall back to adb
    // instead of returning the last frame of the old orientation.
    session.frameBuffer = null
    const next = spawnDecoder(session, onFrame, markReady)
    session.videoProcess = next
    stopDecoder(previous)
    writeToDecoder(next, fromSps)
  }

  // Feed the H.264 packets into the decoder. Session packets carry nothing
  // the SPS does not, so they are dropped.
  const feed = createPacketReader(layout, (packet) => {
    if (packet.kind === "session") return
    change.fromSps = null
    change.size = null
    scanFrameSize(packet.data)
    if (change.fromSps && change.size) {
      restartDecoder(change.fromSps, change.size)
    } else {
      writeToDecoder(session.videoProcess, packet.data)
    }
    if (packet.kind === "media") writeToDecoder(session.videoProcess, ACCESS_UNIT_DELIMITER)
  })

  videoSocket.on("error", (err: Error) => {
    console.error(`[scrcpy] Video socket error for ${session.serial}:`, err.message)
    session.videoSocket = null
  })

  videoSocket.on("close", () => {
    session.videoSocket = null
    // No more stream is coming (the server died or the device went away).
    // End the decoder's input so it exits now rather than waiting forever on
    // a pipe nobody writes to.
    const decoder = session.videoProcess
    if (decoder?.stdin && !decoder.stdin.destroyed) decoder.stdin.end()
  })

  // Write any overflow bytes captured during the metadata read first.
  if (initialData && initialData.length > 0) feed(initialData)
  videoSocket.on("data", feed)
  // receiveDeviceMeta left the socket paused so no stream bytes were lost
  // while the caller set things up; start the flow now that it is fed.
  videoSocket.resume()

  return firstFramePromise
}

// Existence alone is not enough for either the scrcpy binary or the server: a
// directory satisfies existsSync, and `adb push <dir>` then creates the remote
// scrcpy-server.jar as a directory, which fails later with a confusing error.
// Rejecting non-files here keeps that mistake local and legible.
function isExistingFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

function findScrcpyBinaryOnPath(): string | null {
  const command = process.platform === "win32" ? "where" : "which"
  try {
    const output = execFileSync(command, ["scrcpy"], {
      encoding: "utf8",
      timeout: 5000,
    })
    const lines = output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    for (const line of lines) {
      if (isExistingFile(line)) {
        return line
      }
    }
  } catch {
    // scrcpy not on PATH or lookup failed
  }
  return null
}

// Upstream ships exactly two layouts, and both keep the client and the server
// one relative step apart:
//
//   portable/flat   <dir>/scrcpy          <dir>/scrcpy-server
//   prefix install  <prefix>/bin/scrcpy   <prefix>/share/scrcpy/scrcpy-server
//
// The flat form comes from the release archives (Windows zip, Linux tar.gz and
// macOS all build with -Dportable=true); the prefix form from `ninja install`,
// install_release.sh and distro packages, where server/meson.build installs to
// 'share/scrcpy' and the client compiles in PREFIX "/share/scrcpy/". Deriving
// one end from the other is therefore exact rather than a guess, and it adapts
// to any prefix -- /usr, /usr/local, /opt/homebrew, a Nix store path, Termux --
// without naming a single absolute location.
const SERVER_FILENAME = "scrcpy-server"

function clientFilename(): string {
  return process.platform === "win32" ? "scrcpy.exe" : "scrcpy"
}

// Where to look for a file's counterpart, most specific first.
//
// Symlink farms (Homebrew's bin/scrcpy -> Cellar/scrcpy/<v>/bin/scrcpy) would
// otherwise derive the counterpart from the link's directory instead of the
// install's -- and the link is usually the file itself, not its directory, so
// the whole path has to be resolved rather than just the parent. Both
// directories are searched: the resolved one is where the install keeps its own
// files, while the link's directory is what anchors the <prefix>/share layout
// for a distro that symlinks only the binary. A path that cannot be resolved
// contributes just its literal directory, so a broken symlink degrades to
// "not found" rather than throwing.
function installDirsOf(filePath: string): string[] {
  const dirs = [path.dirname(filePath)]
  try {
    dirs.unshift(path.dirname(fs.realpathSync(filePath)))
  } catch {
    // Unresolvable link: its literal directory is all there is to go on.
  }
  return [...new Set(dirs)]
}

function firstExistingFile(candidates: string[]): string | null {
  for (const candidate of candidates) {
    const normalized = path.normalize(candidate)
    if (isExistingFile(normalized)) {
      return normalized
    }
  }
  return null
}

/**
 * Find the scrcpy client belonging to the same install as `serverPath`.
 *
 * Probing it means executing a binary next to, or one prefix step above,
 * whatever SCRCPY_SERVER_PATH points at. That is a deliberate choice: the very
 * file it pairs with is about to be pushed to the device and executed there, so
 * the user already has to trust that install for a session to be possible at all.
 */
function clientForServer(serverPath: string): string | null {
  const candidates: string[] = []

  for (const dir of installDirsOf(serverPath)) {
    candidates.push(path.join(dir, clientFilename()))

    // <prefix>/share/scrcpy/scrcpy-server -> <prefix>/bin/scrcpy
    if (path.basename(dir) === "scrcpy" && path.basename(path.dirname(dir)) === "share") {
      candidates.push(path.join(dir, "..", "..", "bin", clientFilename()))
    }
  }

  return firstExistingFile(candidates)
}

/** Find the scrcpy-server belonging to the same install as `clientPath`. */
function serverForClient(clientPath: string): string | null {
  const candidates: string[] = []

  for (const dir of installDirsOf(clientPath)) {
    candidates.push(path.join(dir, SERVER_FILENAME))

    // <prefix>/bin/scrcpy -> <prefix>/share/scrcpy/scrcpy-server
    if (path.basename(dir) === "bin") {
      candidates.push(path.join(dir, "..", "share", "scrcpy", SERVER_FILENAME))
    }
  }

  return firstExistingFile(candidates)
}

// Asking the package manager where it put the server keeps discovery honest on
// hosts we have never seen: it reports the prefix that distribution actually
// chose instead of us enumerating the ones we happen to know. Only reached when
// neither SCRCPY_SERVER_PATH nor PATH resolved, so the cost is not paid in the
// common case. Windows has no equivalent, and needs none -- its installs are the
// portable archives that PATH discovery already covers.
const PACKAGE_QUERIES: ReadonlyArray<{
  command: string
  args: string[]
  map?: (line: string) => string
}> = [
  // Debian ships the jar in its own package, so ask for that one first.
  { command: "dpkg", args: ["-L", "scrcpy-server"] },
  { command: "dpkg", args: ["-L", "scrcpy"] },
  // "<pkg> <path>", and the path may itself contain spaces, so strip only
  // the package name rather than splitting the whole line on whitespace.
  { command: "pacman", args: ["-Ql", "scrcpy"], map: (line) => line.replace(/^\S+\s+/, "") },
  { command: "rpm", args: ["-ql", "scrcpy"] },
  { command: "apk", args: ["info", "-L", "scrcpy"] },
  {
    command: "brew",
    args: ["--prefix", "scrcpy"],
    map: (line) => path.join(line, "share", "scrcpy", SERVER_FILENAME),
  },
]

function serverFromPackageManager(): string | null {
  // None of these managers exist on Windows, so every query would be a spawn
  // that can only fail. Skipping them keeps the miss path cheap on the platform
  // the comment above already excludes.
  if (process.platform === "win32") {
    return null
  }

  for (const query of PACKAGE_QUERIES) {
    let output: string
    try {
      output = execFileSync(query.command, query.args, {
        encoding: "utf8",
        timeout: 5000,
        // A tool that does not know the package writes to stderr and exits
        // non-zero. That is an expected outcome of asking, not a fault worth
        // showing the user, so keep it out of the MCP server's log.
        stdio: ["ignore", "pipe", "ignore"],
      })
    } catch {
      // Tool absent, or it does not know the package. Try the next one.
      continue
    }

    for (const rawLine of output.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line) continue

      let candidate = query.map ? query.map(line) : line
      if (!candidate) continue
      // apk lists package contents relative to the filesystem root.
      if (!path.isAbsolute(candidate)) {
        candidate = path.join(path.sep, candidate)
      }

      if (path.basename(candidate) === SERVER_FILENAME && isExistingFile(candidate)) {
        return candidate
      }
    }
  }

  return null
}

export interface ScrcpyInstall {
  serverPath: string
  // The client that belongs to the same install, when one could be derived. It
  // is the only trustworthy source for the version of `serverPath`.
  clientPath: string | null
  // Which rung resolved the install: the SCRCPY_SERVER_PATH env var, the client
  // found on PATH, or a package manager's own records.
  origin: "env-path" | "path" | "package-manager"
}

/**
 * Resolve the scrcpy install to use, without memoization. Prefer
 * resolveScrcpyInstall() at call sites; this uncached form exists so the
 * resolution ladder can be unit-tested independently of the cache.
 *
 * Every rung yields a client/server *pair* anchored on one end. Resolving the
 * two separately is what let the reported version describe a different install
 * than the file being pushed, which the server rejects outright:
 * "The server version (3.3.4) does not match the client (1.25)".
 */
export function computeScrcpyInstall(): ScrcpyInstall | null {
  // Setting SCRCPY_SERVER_PATH is the user designating one specific install, so
  // that install's own client is the authority on its version -- even when some
  // other scrcpy comes first on PATH.
  const envPath = process.env.SCRCPY_SERVER_PATH
  if (envPath && isExistingFile(envPath)) {
    return { serverPath: envPath, clientPath: clientForServer(envPath), origin: "env-path" }
  }

  // Only one scrcpy on PATH can ever run, so the first match is unambiguous.
  // Deriving the server from it keeps the pair consistent.
  const clientOnPath = findScrcpyBinaryOnPath()
  if (clientOnPath) {
    const serverPath = serverForClient(clientOnPath)
    if (serverPath) {
      return { serverPath, clientPath: clientOnPath, origin: "path" }
    }
  }

  const packagedServer = serverFromPackageManager()
  if (packagedServer) {
    return {
      serverPath: packagedServer,
      clientPath: clientForServer(packagedServer),
      origin: "package-manager",
    }
  }

  return null
}

/**
 * Resolve the scrcpy-server path, without memoization. Prefer
 * findScrcpyServer() at call sites; this uncached form exists so the
 * resolution ladder can be unit-tested independently of the cache.
 */
export function computeScrcpyServerPath(): string | null {
  return computeScrcpyInstall()?.serverPath ?? null
}

// Only successful resolutions are cached. Caching the miss too would bound the
// cost identically, but it would also turn "install scrcpy and retry" into
// "install scrcpy and restart the MCP server", and a miss costs nothing to
// re-run beyond the failed lookup it already performed.
let cachedScrcpyInstall: ScrcpyInstall | null = null

/**
 * Resolve the scrcpy install. Memoized, so a single session start runs the
 * discovery commands once and every caller sees the same client/server pair.
 */
export function resolveScrcpyInstall(): ScrcpyInstall | null {
  if (!cachedScrcpyInstall) {
    cachedScrcpyInstall = computeScrcpyInstall()
  }
  return cachedScrcpyInstall
}

/** Resolve the scrcpy-server path to push. Memoized via resolveScrcpyInstall(). */
export function findScrcpyServer(): string | null {
  return resolveScrcpyInstall()?.serverPath ?? null
}

// Memoized: the version cannot change mid-process, and the uncached form runs
// a blocking execFileSync per call. Caching also guarantees every caller in a
// session start sees the same version, so the server launch args and the
// client's protocol expectations can never disagree.
let cachedScrcpyVersion: DetectedVersion | null = null

export interface DetectedVersion {
  version: string
  // Where the version was resolved from: the SCRCPY_SERVER_VERSION env var, the
  // client paired with the server that SCRCPY_SERVER_PATH names, the client
  // found on PATH, the client of a package-manager-reported install, or the
  // built-in default constant.
  source: "env" | "binary" | "server-sibling" | "package-manager" | "default"
}

// Which rung anchored the install, expressed as the version's provenance. The
// names predate the pairing rework and are kept so the `version` tool's output
// stays stable for existing users.
const VERSION_SOURCE_BY_ORIGIN: Record<ScrcpyInstall["origin"], DetectedVersion["source"]> = {
  "env-path": "server-sibling",
  path: "binary",
  "package-manager": "package-manager",
}

function probeScrcpyBinaryVersion(binary: string): string | null {
  try {
    const output = execFileSync(binary, ["--version"], {
      timeout: 5000,
      encoding: "utf8",
    })
    // Output format: "scrcpy 2.7 <https://github.com/Genymobile/scrcpy>"
    // or: "scrcpy 1.25 <https://github.com/Genymobile/scrcpy>"
    const match = output.match(/scrcpy\s+(\d+\.\d+(?:\.\d+)?)/)
    return match ? match[1] : null
  } catch {
    // Binary missing or not executable
    return null
  }
}

/**
 * Resolve the scrcpy version and where it came from, without memoization.
 * Prefer detectScrcpyVersionInfo() at call sites; this uncached form exists
 * so the resolution ladder can be unit-tested independently of the cache.
 */
export function computeScrcpyVersionInfo(): DetectedVersion {
  // An explicit override, and independent of which install is found.
  const envVersion = process.env.SCRCPY_SERVER_VERSION
  if (envVersion) {
    return { version: envVersion, source: "env" }
  }

  // Ask the client that belongs to the very server we are about to push, rather
  // than whatever scrcpy answers first on PATH.
  const install = resolveScrcpyInstall()
  if (install?.clientPath) {
    const version = probeScrcpyBinaryVersion(install.clientPath)
    if (version) {
      return { version, source: VERSION_SOURCE_BY_ORIGIN[install.origin] }
    }
  }

  console.error(
    `[scrcpy] Warning: could not detect scrcpy version -- no scrcpy client was ` +
      `found for the resolved scrcpy-server, and SCRCPY_SERVER_VERSION is not ` +
      `set; falling back to default ${SCRCPY_SERVER_VERSION}. Set ` +
      `SCRCPY_SERVER_VERSION if the installed server version differs.`
  )
  return { version: SCRCPY_SERVER_VERSION, source: "default" }
}

/**
 * Detect the installed scrcpy version and its source. Memoized: the version
 * cannot change mid-process, so every caller sees a single consistent result
 * and the `source` can never disagree with the `version` it accompanies.
 */
export function detectScrcpyVersionInfo(): DetectedVersion {
  if (!cachedScrcpyVersion) {
    cachedScrcpyVersion = computeScrcpyVersionInfo()
  }
  return cachedScrcpyVersion
}

/**
 * Detect the installed scrcpy version string. Falls back to the
 * SCRCPY_SERVER_VERSION constant if detection fails.
 */
export function detectScrcpyVersion(): string {
  return detectScrcpyVersionInfo().version
}

/**
 * Test-only: clear the memoized install and version so the ladders can be
 * exercised fresh without depending on call order across test files. Both are
 * cleared together because the version ladder resolves the install.
 */
/** Stores a session as startSession would, for tests that drive the teardown. */
export function __storeSessionForTests(session: ScrcpySession): void {
  sessions.set(session.serial, session)
}

export function __deleteSessionForTests(serial: string): void {
  sessions.delete(serial)
}

export function __resetScrcpyDetectionCachesForTests(): void {
  cachedScrcpyVersion = null
  cachedScrcpyInstall = null
}

interface ParsedVersion {
  major: number
  minor: number
  patch: number
}

function parseVersion(version: string): ParsedVersion {
  const parts = version.split(".").map(Number)
  return {
    major: parts[0] || 0,
    minor: parts[1] || 0,
    patch: parts[2] || 0,
  }
}

function isVersionAtLeast(
  version: string,
  minMajor: number,
  minMinor: number,
  minPatch: number
): boolean {
  const v = parseVersion(version)
  if (v.major !== minMajor) return v.major > minMajor
  if (v.minor !== minMinor) return v.minor > minMinor
  return v.patch >= minPatch
}

function generateScid(): number {
  // Generate a random 31-bit positive integer (scrcpy uses hex format)
  return Math.floor(Math.random() * 0x7FFFFFFF) + 1
}

function scidOption(scid: number): string {
  return `scid=${scid.toString(16).padStart(8, "0")}`
}

/**
 * The shell command that kills one session's scrcpy server. The server's
 * command line is `app_process / com.genymobile.scrcpy.Server <version>
 * scid=…` or, through the launcher, `app_process / ScrcpyMcpLauncher scid=…`,
 * so the session id is what both have in common, and what tells this
 * session's server from any other scrcpy on the device. It never matches
 * scrcpy's cleanup process, whose arguments are only the settings to restore.
 *
 * The last character goes in a bracket expression so the pattern does not
 * match the shell running pkill, whose own command line holds the pattern.
 * Exported for tests.
 */
export function serverKillCommand(scid: number): string {
  const option = scidOption(scid)
  return `pkill -f '${option.slice(0, -1)}[${option.slice(-1)}]'`
}

async function killServer(serial: string, scid: number): Promise<void> {
  try {
    await execAdbShell(serial, serverKillCommand(scid))
  } catch {
    // pkill exits non-zero when no process matched: the server already ended.
  }
}

function getSocketName(scid: number): string {
  if (scid === -1) {
    return "scrcpy"
  }
  return `scrcpy_${scid.toString(16).padStart(8, "0")}`
}

export async function pushScrcpyServer(serial: string, serverPath: string): Promise<void> {
  await execAdb(["-s", serial, "push", serverPath, SCRCPY_SERVER_PATH_LOCAL], 30000)
}

export async function setupPortForwarding(
  serial: string,
  scid: number
): Promise<number> {
  const socketName = getSocketName(scid)
  const { stdout } = await execAdb(
    ["-s", serial, "forward", "tcp:0", `localabstract:${socketName}`]
  )
  const output = stdout.trim()
  const port = Number(output)
  if (!/^\d+$/.test(output) || port < 1 || port > 65535) {
    throw new Error(`adb forward did not return a valid TCP port: ${JSON.stringify(stdout)}`)
  }
  return port
}

export async function removePortForwarding(serial: string, port: number): Promise<void> {
  try {
    await execAdb(["-s", serial, "forward", "--remove", `tcp:${port}`])
  } catch {
    // Ignore errors if forwarding doesn't exist
  }
}

// scrcpy 4.0 renamed send_codec_meta to send_stream_meta (whose header gains a
// 4-byte flags field, see V4_DEVICE_META_SIZE). All other send_* options kept
// their names and defaults, and the server ignores unknown options with a
// warning, so the arg lists differ only in that one flag. Exported for tests.
//
// "direct" puts the options on the app_process command line, as scrcpy's own
// client does. "launcher" passes them in an environment variable instead and
// starts ScrcpyMcpLauncher, so the command line stays short (see launcher.ts).
export function buildServerArgs(
  serial: string,
  scid: number,
  version: string,
  options: ScrcpySessionOptions = {},
  launch: ServerLaunch = "direct"
): string[] {
  const serverOptions = buildServerOptions(scid, version, options)

  if (launch === "direct") {
    return [
      "-s", serial, "shell",
      `CLASSPATH=${SCRCPY_SERVER_PATH_LOCAL}`,
      "app_process",
      "/",
      "com.genymobile.scrcpy.Server",
      ...serverOptions,
    ]
  }

  // The device shell splits the variable back into words, so an option with
  // whitespace or a quote would change meaning. None of ours can, but fail
  // loudly rather than start a server with mangled options.
  const unsafe = serverOptions.find((option) => /[\s'"\\]/.test(option))
  if (unsafe !== undefined) {
    throw new Error(`Server option cannot be passed through the launcher: ${unsafe}`)
  }

  return [
    "-s", serial, "shell",
    `${SCRCPY_LAUNCHER_ARGS_ENV}='${serverOptions.join(" ")}'`,
    // The server jar must come first: the server takes the first entry as its
    // own path, to delete it on exit.
    `CLASSPATH=${SCRCPY_SERVER_PATH_LOCAL}:${SCRCPY_LAUNCHER_PATH_LOCAL}`,
    "app_process",
    "/",
    SCRCPY_LAUNCHER_CLASS,
    // Ignored by the launcher. It puts the session id on the command line, as
    // the direct start does, so killServer can find this session's server.
    scidOption(scid),
  ]
}

export type ServerLaunch = "direct" | "launcher"

function buildServerOptions(
  scid: number,
  version: string,
  options: ScrcpySessionOptions
): string[] {
  const {
    maxSize = 1024,
    maxFps = 30,
    videoBitRate = 8000000,
    audio = false,
    audioSource = "output",
    audioDup = false,
    stayAwake = false,
    screenOffTimeout,
  } = options

  const streamMetaArg = isVersionAtLeast(version, 4, 0, 0)
    ? "send_stream_meta=true"
    : "send_codec_meta=true"

  const args = [
    version,
    scidOption(scid),
    `log_level=verbose`,
    `max_size=${maxSize}`,
    `max_fps=${maxFps}`,
    `video_bit_rate=${videoBitRate}`,
    "tunnel_forward=true",
    "control=true",
    `audio=${audio}`,
    "video=true",
    "cleanup=true",
    "power_off_on_close=false",
    // Off, so the server answers GET_CLIPBOARD with the device clipboard. With
    // autosync on, it never answers that request and only reports a clipboard
    // when it changes, so clipboard_get returned text only when such a change
    // happened to arrive while it waited (right after clipboard_set) and
    // otherwise timed out. Nothing here uses the automatic sync itself.
    "clipboard_autosync=false",
    "downsize_on_error=false",
    "send_device_meta=true",
    // Each packet comes with its size, so the decoder can be told where a
    // frame ends instead of waiting for the next one (see startVideoStream).
    "send_frame_meta=true",
    "send_dummy_byte=true",
    streamMetaArg,
    "video_codec=h264",
  ]

  if (audio) {
    args.push(
      "audio_codec=raw",
      `audio_source=${audioSource}`,
    )
    if (audioDup) args.push("audio_dup=true")
  }

  // Both keep the screen usable for long automations. stay_awake holds the
  // device on but only while it is plugged in, so screen_off_timeout is the
  // one that works on battery. The server restores the previous values on
  // exit (cleanup=true), so nothing leaks past the session.
  if (stayAwake) {
    args.push("stay_awake=true")
  }

  if (screenOffTimeout !== undefined) {
    if (!Number.isInteger(screenOffTimeout) || screenOffTimeout <= 0) {
      throw new Error(
        `screenOffTimeout must be a positive whole number of seconds, got ${screenOffTimeout}`
      )
    }
    // Older servers reject unknown options and refuse to start, which would
    // cost the caller the whole session over a convenience setting.
    if (isVersionAtLeast(version, 2, 5, 0)) {
      // The server writes this straight into Android's `screen_off_timeout`
      // setting, which is milliseconds — scrcpy's own CLI takes seconds and
      // converts, and so do we. Passing seconds through unscaled would blank
      // the screen almost immediately, the opposite of what the caller asked.
      args.push(`screen_off_timeout=${screenOffTimeout * 1000}`)
    } else {
      console.error(
        `[scrcpy] screen_off_timeout needs scrcpy 2.5+, ignoring it on ${version}`
      )
    }
  }

  return args
}

// Cap on the retained server stderr tail. The adb child lives for the whole
// session and the server runs at log_level=verbose, so an uncapped buffer would
// grow without bound while only ever being read on connect failure. The errors
// worth surfacing (e.g. a version mismatch) are the last thing written before
// the server dies, so keeping the tail loses nothing.
const MAX_SERVER_STDERR_BYTES = 8192

export interface ServerExit {
  code: number | null
  signal: NodeJS.Signals | null
}

export interface ScrcpyServerProcess {
  process: ChildProcess
  // Stderr emitted by the server process since spawn, truncated to the last
  // MAX_SERVER_STDERR_BYTES. Collected so it can be surfaced in
  // connection-timeout errors when the server exits immediately (e.g. due to a
  // version mismatch).
  stderr: string
  // Set once the adb child exits. The scrcpy server runs in the foreground of
  // that adb shell, so an exit before the client connects means the server died
  // (e.g. version mismatch) and no amount of retrying will reach it.
  exit: ServerExit | null
}

/**
 * Build the error for a session whose server never accepted a connection. Pure
 * so the diagnostics that matter here — the server's own stderr, and whether it
 * died rather than timed out — can be tested without standing up adb, port
 * forwarding, and sockets.
 */
export function formatConnectFailure(
  port: number,
  timeoutMs: number,
  server: Pick<ScrcpyServerProcess, "stderr" | "exit">,
  launch?: ServerLaunch
): string {
  const lines: string[] = []

  if (server.exit) {
    lines.push(
      `The scrcpy server exited (${describeExit(server.exit)}) before accepting a ` +
        `connection on port ${port}.`
    )
  } else {
    lines.push(
      `Failed to connect to scrcpy server on port ${port} within ${timeoutMs}ms`
    )
  }

  lines.push(...serverDiagnostics(server.stderr, launch))
  return lines.join("\n")
}

/**
 * Build the error for a server that accepted the session's sockets and then
 * died before sending a video frame. Without it the session would be handed
 * back as started and the agent would only find out from the next tool call.
 */
export function formatServerExitAfterConnect(
  server: Pick<ScrcpyServerProcess, "stderr"> & { exit: ServerExit },
  launch?: ServerLaunch
): string {
  return [
    `The scrcpy server exited (${describeExit(server.exit)}) right after the ` +
      `session connected, before sending a video frame.`,
    ...serverDiagnostics(server.stderr, launch),
  ].join("\n")
}

function describeExit(exit: ServerExit): string {
  return exit.signal ? `signal ${exit.signal}` : `exit code ${exit.code}`
}

function serverDiagnostics(stderr: string, launch?: ServerLaunch): string[] {
  const lines: string[] = []
  const serverStderr = stderr.trim()
  if (serverStderr) {
    lines.push(`Server stderr:\n${serverStderr}`)
  }
  // The abort the launcher exists to avoid.
  if (/stack corruption detected/.test(serverStderr)) {
    lines.push(samsungAbortHint(launch))
  }
  return lines
}

function samsungAbortHint(launch?: ServerLaunch): string {
  const bug =
    "This matches a Samsung firmware bug that aborts the server when its command " +
    "line is long (Genymobile/scrcpy#7169)."
  if (launch === "direct") {
    return `${bug} scrcpy-mcp avoids it by starting the server through its launcher, ` +
      "but this server was started directly: SCRCPY_MCP_LAUNCHER is set to 0, or the " +
      "launcher could not be pushed or did not start (the MCP server's log says which)."
  }
  if (launch === "launcher") {
    return `${bug} This server was started through scrcpy-mcp's launcher, which keeps ` +
      "the command line short, so the firmware may be failing on something else."
  }
  return `${bug} scrcpy-mcp avoids it by starting the server through its launcher.`
}

/**
 * Whether a server started through the launcher died without the scrcpy server
 * ever running: the launcher jar missing or unloadable, say. The server reports
 * its own failures (a version mismatch, an encoder error) on stderr with a
 * "[server]" prefix, and those would fail just the same without the launcher.
 * A server that is still running when the connection times out did start.
 */
export function launcherFailedToStart(
  server: Pick<ScrcpyServerProcess, "stderr" | "exit">
): boolean {
  return server.exit !== null && !/\[server\]/.test(server.stderr)
}

export function startScrcpyServer(
  serial: string,
  scid: number,
  options: ScrcpySessionOptions = {},
  launch: ServerLaunch = "direct"
): Promise<ScrcpyServerProcess> {
  const version = detectScrcpyVersion()
  console.error(`[scrcpy] Using scrcpy server version: ${version} (${launch})`)
  const serverArgs = buildServerArgs(serial, scid, version, options, launch)

  const child = spawn(ADB_PATH, serverArgs, {
    detached: true,
    stdio: ["ignore", "ignore", "pipe"],
  })

  // Retained as raw bytes so the cap is actually a byte cap and so a multi-byte
  // character straddling two chunks survives: decoding is deferred to the getter,
  // which sees the whole buffer at once.
  let stderrBuffer = Buffer.alloc(0)
  // Separate decoder for the live log lines, which are emitted per chunk and so
  // would otherwise mangle a character split across a chunk boundary.
  const stderrDecoder = new StringDecoder("utf8")
  let exitInfo: ServerExit | null = null

  child.once("exit", (code, signal) => {
    exitInfo = { code, signal }
  })

  if (child.stderr) {
    child.stderr.on("data", (data: Buffer) => {
      stderrBuffer = Buffer.concat([stderrBuffer, data])
      if (stderrBuffer.length > MAX_SERVER_STDERR_BYTES) {
        stderrBuffer = stderrBuffer.subarray(
          stderrBuffer.length - MAX_SERVER_STDERR_BYTES
        )
      }
      const msg = stderrDecoder.write(data).trim()
      if (msg) {
        console.error(`[scrcpy-server] ${msg}`)
      }
    })
  }

  return new Promise((resolve, reject) => {
    child.once("error", (err) => {
      reject(new Error(
        `Failed to start scrcpy server for ${serial}: ${err.message}`,
        { cause: err }
      ))
    })

    child.once("spawn", () => {
      child.unref()
      resolve({
        process: child,
        get stderr() { return stderrBuffer.toString("utf8") },
        get exit() { return exitInfo },
      })
    })
  })
}



// In forward tunnel mode, `adb forward` accepts TCP connections even when no
// server is listening behind the tunnel. To detect that the server is actually
// ready we read the dummy byte (sent by scrcpy with send_dummy_byte=true) after
// the TCP connection is established. If the read fails, the server is not ready.
const connectAndVerify = async (port: number, timeout = 10000): Promise<net.Socket> =>
  new Promise((resolve, reject) => {
    const socket = net.createConnection({ port, host: "127.0.0.1" })
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      socket.destroy()
      reject(new Error(`Connection timeout to port ${port}`))
    }, timeout)

    const fail = (err: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      reject(err)
    }

    socket.on("error", (err) => fail(
      new Error(`Socket error connecting to port ${port}`, { cause: err })
    ))

    socket.on("connect", () => {
      // TCP connected to the ADB tunnel. Now read the dummy byte to verify
      // the scrcpy server is actually listening behind the tunnel.
      socket.once("data", (chunk: Buffer) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (chunk.length > 1) {
          socket.unshift(chunk.subarray(1))
        }
        // Pause so data is buffered until the caller attaches its own handlers
        socket.pause()
        resolve(socket)
      })

      socket.once("close", () => fail(
        new Error("Socket closed before dummy byte received")
      ))
    })
  })

const connectToServer = async (port: number, timeout = 10000): Promise<net.Socket> =>
  new Promise((resolve, reject) => {
    const socket = net.createConnection({ port, host: "127.0.0.1" })
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error(`Connection timeout to port ${port}`))
    }, timeout)

    socket.on("connect", () => {
      clearTimeout(timer)
      resolve(socket)
    })

    socket.on("error", (err) => {
      clearTimeout(timer)
      reject(new Error(`Socket error connecting to port ${port}`, { cause: err }))
    })
  })

interface DeviceMetaResult {
  width: number
  height: number
  overflow: Buffer
}

export interface VideoMetaLayout {
  metaSize: number
  widthOffset: number
  heightOffset: number
}

// Byte layout of the video-socket metadata header for a given server version.
// Exported for tests.
export function videoMetaLayout(version: string): VideoMetaLayout {
  if (isVersionAtLeast(version, 4, 0, 0)) {
    return {
      metaSize: V4_DEVICE_META_SIZE,
      widthOffset: V4_VIDEO_WIDTH_OFFSET,
      heightOffset: V4_VIDEO_HEIGHT_OFFSET,
    }
  }
  return {
    metaSize: DEVICE_META_SIZE,
    widthOffset: VIDEO_WIDTH_OFFSET,
    heightOffset: VIDEO_HEIGHT_OFFSET,
  }
}

export type AudioHeader =
  | { kind: "codec"; codec: "raw" | "opus" | "aac" | "flac" }
  | { kind: "disabled" }
  | { kind: "error" }
  | { kind: "unknown"; id: number }

export function parseAudioHeader(buffer: Buffer): AudioHeader {
  if (buffer.length < AUDIO_HEADER_SIZE) {
    return { kind: "unknown", id: -1 }
  }
  const id = buffer.readUInt32BE(0)

  if (id === AUDIO_STREAM_DISABLED) return { kind: "disabled" }
  if (id === AUDIO_STREAM_CONFIG_ERROR) return { kind: "error" }
  if (id === AUDIO_CODEC_ID_RAW) return { kind: "codec", codec: "raw" }
  if (id === AUDIO_CODEC_ID_OPUS) return { kind: "codec", codec: "opus" }
  if (id === AUDIO_CODEC_ID_AAC) return { kind: "codec", codec: "aac" }
  if (id === AUDIO_CODEC_ID_FLAC) return { kind: "codec", codec: "flac" }

  return { kind: "unknown", id }
}

interface AudioHeaderResult {
  header: AudioHeader
  overflow: Buffer
}

// Exported for tests.
export const receiveAudioHeader = async (
  socket: net.Socket,
  port: number
): Promise<AudioHeaderResult> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => {
      socket.off("data", onData)
      socket.off("error", onError)
      resolve({ header: { kind: "disabled" }, overflow: Buffer.alloc(0) })
    }, AUDIO_HEADER_TIMEOUT_MS)

    let buffer = Buffer.alloc(0)

    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])

      if (buffer.length >= AUDIO_HEADER_SIZE) {
        clearTimeout(timer)
        socket.off("data", onData)
        socket.off("error", onError)
        // Back to paused mode: a flowing socket with no "data" listener
        // silently discards everything that arrives before the audio hub
        // attaches its own handler.
        socket.pause()

        const header = parseAudioHeader(buffer)
        const overflow = buffer.length > AUDIO_HEADER_SIZE
          ? Buffer.from(buffer.subarray(AUDIO_HEADER_SIZE))
          : Buffer.alloc(0)

        resolve({ header, overflow })
      }
    }

    const onError = (err: Error) => {
      clearTimeout(timer)
      socket.off("data", onData)
      socket.off("error", onError)
      console.error(
        `[scrcpy] Audio socket error on port ${port}:`,
        err.message
      )
      resolve({ header: { kind: "disabled" }, overflow: Buffer.alloc(0) })
    }

    socket.on("data", onData)
    socket.on("error", onError)
    socket.resume()
  })

// Exported for tests.
export const receiveDeviceMeta = async (
  socket: net.Socket,
  port: number,
  layout: VideoMetaLayout
): Promise<DeviceMetaResult> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("data", onData)
      socket.off("error", onError)
      reject(new Error(`Timeout waiting for device metadata on port ${port}`))
    }, 10000)

    let buffer = Buffer.alloc(0)

    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])

      if (buffer.length >= layout.metaSize) {
        clearTimeout(timer)
        socket.off("data", onData)
        socket.off("error", onError)
        // Back to paused mode. A flowing socket with no "data" listener drops
        // whatever arrives next, and with audio enabled the audio header read
        // sits between here and startVideoStream — long enough to lose the
        // h264 config packet, after which ffmpeg never decodes a frame.
        socket.pause()

        const deviceName = buffer
          .subarray(DEVICE_NAME_OFFSET, DEVICE_NAME_OFFSET + 64)
          .toString("utf8")
          .replace(/\0+$/, "")
        console.error(`[scrcpy] Device name: ${deviceName}`)

        const width = buffer.readUInt32BE(layout.widthOffset)
        const height = buffer.readUInt32BE(layout.heightOffset)
        console.error(`[scrcpy] Screen size: ${width}x${height}`)

        // Any bytes beyond the metadata are the start of the h264 stream
        const overflow = buffer.length > layout.metaSize
          ? Buffer.from(buffer.subarray(layout.metaSize))
          : Buffer.alloc(0)

        resolve({ width, height, overflow })
      }
    }

    const onError = (err: Error) => {
      clearTimeout(timer)
      socket.off("data", onData)
      socket.off("error", onError)
      reject(new Error(
        `Socket error receiving device metadata on port ${port}`,
        { cause: err }
      ))
    }

    socket.on("data", onData)
    socket.on("error", onError)
    // Resume the socket which was paused by connectAndVerify after the dummy byte
    socket.resume()
  })

export interface DeviceMessageHandlers {
  /** Called once per complete clipboard message, in arrival order. */
  onClipboard: (text: string) => void
  /** Called when the stream can no longer be framed; the buffer is dropped. */
  onError: (message: string) => void
}

/**
 * Parse whatever complete device messages `pending + chunk` contains, returning
 * the bytes left over — the head of a message whose tail has not arrived yet.
 *
 * Framing is the entire job here: messages are not aligned to TCP reads, so one
 * read can carry several messages, a fraction of one, or both. Each type is
 * therefore consumed by its own exact length, and a type that is recognised but
 * ignored still has to be measured, because the bytes after it are a real
 * message.
 *
 * Pure apart from the handlers, so those rules can be tested by feeding buffers
 * in rather than by driving a device.
 */
export function consumeDeviceMessages(
  pending: Buffer,
  chunk: Buffer,
  handlers: DeviceMessageHandlers
): Buffer {
  let buffer = Buffer.concat([pending, chunk])

  // One byte is enough to learn the type; each branch then waits for the rest of
  // its own message.
  while (buffer.length >= 1) {
    const msgType = buffer.readUInt8(0)

    if (msgType === DEVICE_MSG_TYPE_CLIPBOARD) {
      if (buffer.length < 5) break

      const textLength = buffer.readUInt32BE(1)

      if (textLength > MAX_CLIPBOARD_BYTES) {
        handlers.onError(
          `Clipboard payload too large: ${textLength} bytes ` +
            `(max ${MAX_CLIPBOARD_BYTES}), resetting buffer`
        )
        return Buffer.alloc(0)
      }

      if (buffer.length < 5 + textLength) break

      handlers.onClipboard(buffer.toString("utf8", 5, 5 + textLength))
      buffer = buffer.subarray(5 + textLength)
    } else if (msgType === DEVICE_MSG_TYPE_ACK_CLIPBOARD) {
      // The server acknowledges every SET_CLIPBOARD sent with a non-zero
      // sequence. setClipboardViaScrcpy is fire-and-forget, so the sequence is
      // of no use to us — but skipping the ack by its exact length is not
      // optional. Treating it as unparseable used to drop the whole buffer,
      // which discards any clipboard message that arrived in the same read.
      if (buffer.length < DEVICE_MSG_ACK_CLIPBOARD_SIZE) break

      buffer = buffer.subarray(DEVICE_MSG_ACK_CLIPBOARD_SIZE)
    } else {
      // Length is encoded per type, so an unrecognised type leaves nothing to
      // say where the next message starts. Dropping the buffer is the only
      // resync available.
      handlers.onError(`Unknown device message type: ${msgType}, resetting buffer`)
      return Buffer.alloc(0)
    }
  }

  return buffer
}

const startDeviceMessageHandler = (session: ScrcpySession): void => {
  if (!session.controlSocket) return

  // Annotated because Buffer.alloc infers the narrower Buffer<ArrayBuffer>,
  // which the parser's return type does not satisfy.
  let messageBuffer: Buffer = Buffer.alloc(0)

  session.controlSocket.on("data", (data: Buffer) => {
    messageBuffer = consumeDeviceMessages(messageBuffer, data, {
      onClipboard: (text) => {
        session.clipboardContent = text
      },
      onError: (message) => {
        console.error(`[scrcpy] [${session.serial}] ${message}`)
      },
    })
  })
}

// Mirrors the buildServerArgs defaults, so a session started with partial
// options compares equal to a request that spells the same values out.
const SESSION_OPTION_DEFAULTS: ScrcpySessionOptions = {
  maxSize: 1024,
  maxFps: 30,
  videoBitRate: 8000000,
  audio: false,
  audioSource: "output",
  audioDup: false,
  stayAwake: false,
}

function mergeSessionOptions(
  ...sources: Array<ScrcpySessionOptions | undefined>
): ScrcpySessionOptions {
  const merged = { ...SESSION_OPTION_DEFAULTS }
  for (const source of sources) {
    for (const [key, value] of Object.entries(source ?? {})) {
      if (value !== undefined) Object.assign(merged, { [key]: value })
    }
  }
  return merged
}

function audioRestartRefusal(serial: string, users: string[]): Error {
  const descriptions = users.map((user) => {
    if (user === "recording") return "recording (stop it with audio_record_stop)"
    if (user === "playback") return "audio stream (stop it with stop_audio_stream)"
    if (user === "clip") return "clip capture (wait for the clip to finish)"
    return `${user} (stop that audio use before restarting)`
  })
  return new Error(
    `Cannot restart the scrcpy session for ${serial} while audio is in use: ` +
      `${descriptions.join("; ")}.`
  )
}

// An option left undefined in the request is "don't care" and never forces a
// restart — that's what lets startSession(s) reuse whatever is running.
function sessionOptionsMatch(
  current: ScrcpySessionOptions,
  requested: ScrcpySessionOptions
): boolean {
  const keys = [
    "maxSize", "maxFps", "videoBitRate", "audio", "stayAwake", "screenOffTimeout",
  ] as const
  for (const key of keys) {
    const want = requested[key]
    if (want !== undefined && (current[key] ?? SESSION_OPTION_DEFAULTS[key]) !== want) {
      return false
    }
  }

  // audioSource/audioDup are inert unless audio is on for both sides;
  // comparing them otherwise would restart sessions over settings that
  // change nothing.
  if ((requested.audio ?? false) && (current.audio ?? false)) {
    for (const key of ["audioSource", "audioDup"] as const) {
      const want = requested[key]
      if (want !== undefined && (current[key] ?? SESSION_OPTION_DEFAULTS[key]) !== want) {
        return false
      }
    }
  }
  return true
}

// Resolves once the server's adb child has exited. dispose() drops the listener
// when the caller stops waiting first.
function watchServerExit(
  server: ScrcpyServerProcess
): { exited: Promise<void>; dispose: () => void } {
  let onExit: (() => void) | null = null
  const exited = new Promise<void>((resolve) => {
    if (server.exit) {
      resolve()
      return
    }
    onExit = resolve
    server.process.once("exit", onExit)
  })
  return {
    exited,
    dispose: () => {
      if (onExit) server.process.removeListener("exit", onExit)
    },
  }
}

interface LaunchedServer {
  port: number
  scid: number
  serverProcess: ScrcpyServerProcess
  // The video socket, with the dummy byte already consumed.
  socket: net.Socket
  launch: ServerLaunch
}

class LaunchError extends Error {
  readonly launch: ServerLaunch
  // Whether the launcher never got the server running (launcherFailedToStart),
  // judged before killServer: a killed server would look the same.
  readonly launcherFailed: boolean

  constructor(
    message: string,
    launch: ServerLaunch,
    launcherFailed: boolean,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.launch = launch
    this.launcherFailed = launcherFailed
  }
}

// Pushes the server, starts it and waits until it accepts the video socket.
// On failure everything it set up is torn down again, so the caller can retry.
async function launchAndConnect(
  s: string,
  serverPath: string,
  options: ScrcpySessionOptions,
  launch: ServerLaunch
): Promise<LaunchedServer> {
  await pushScrcpyServer(s, serverPath)

  const scid = generateScid()
  const port = await setupPortForwarding(s, scid)

  let serverProcess: ScrcpyServerProcess
  try {
    serverProcess = await startScrcpyServer(s, scid, options, launch)
  } catch (err) {
    await removePortForwarding(s, port)
    throw err
  }

  const connectTimeout = 10000
  const retryInterval = 100
  const deadline = Date.now() + connectTimeout
  let socket: net.Socket | null = null
  let lastError: Error | null = null

  // In forward tunnel mode, adb forward accepts TCP connections even when
  // the server hasn't created its LocalServerSocket yet. connectAndVerify
  // reads the dummy byte after TCP connect to confirm the server is live.
  // (scrcpy 4.x still sends the dummy byte; only the codec-meta header
  // layout differs, handled in startSession via videoMetaLayout.)
  while (Date.now() < deadline) {
    try {
      socket = await connectAndVerify(port, 2000)
      break
    } catch (err) {
      lastError = err as Error
      // The adb child is gone, so the server it was running is gone too.
      // Retrying can only burn the rest of the timeout before reporting a
      // failure we already know about.
      if (serverProcess.exit) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, retryInterval))
    }
  }

  if (!socket) {
    // Describe the failure before killing the server. Once killed, a server
    // that was still waiting would read as one that died on its own: the
    // message would report an exit instead of the timeout, and startSession
    // would retry without the launcher for nothing.
    const failure = new LaunchError(
      formatConnectFailure(port, connectTimeout, serverProcess, launch),
      launch,
      launch === "launcher" && launcherFailedToStart(serverProcess),
      { cause: lastError }
    )
    await killServer(s, scid)
    try {
      await removePortForwarding(s, port)
    } catch {
      // Ignore if forwarding doesn't exist
    }
    throw failure
  }

  return { port, scid, serverProcess, socket, launch }
}

const pendingStarts = new Set<Promise<ScrcpySession>>()
const sessionQueues = new Map<string, Promise<void>>()
let refusingStarts = false

function queueSessionOperation<T>(serial: string, operation: () => Promise<T>): Promise<T> {
  const previous = sessionQueues.get(serial) ?? Promise.resolve()
  const result = previous.then(operation)
  const settled = result.then(() => undefined, () => undefined)
  sessionQueues.set(serial, settled)
  void settled.then(() => {
    if (sessionQueues.get(serial) === settled) sessionQueues.delete(serial)
  })
  return result
}

type SessionLauncher = (
  serial: string,
  options: ScrcpySessionOptions,
  serverPath: string
) => Promise<ScrcpySession>

let launchSessionImpl: SessionLauncher = launchSession

/** Replaces only launching and connecting; session reuse and teardown still run. */
export function __setSessionLaunchForTests(launch: SessionLauncher | null): void {
  launchSessionImpl = launch ?? launchSession
}

export function startSession(
  serial: string,
  options: ScrcpySessionOptions = {},
  audioUser?: AudioSinkKind
): Promise<ScrcpySession> {
  if (refusingStarts) {
    return Promise.reject(new Error("The server is shutting down"))
  }
  const start = resolveSerial(serial).then((s) => queueSessionOperation(s, () => {
    if (refusingStarts) throw new Error("The server is shutting down")
    return openSession(s, options, audioUser)
  }))
  pendingStarts.add(start)
  const settle = () => {
    pendingStarts.delete(start)
  }
  start.then(settle, settle)
  return start
}

async function openSession(
  s: string,
  options: ScrcpySessionOptions,
  audioUser?: AudioSinkKind
): Promise<ScrcpySession> {
  const serverPath = findScrcpyServer()
  if (!serverPath) {
    throw new Error(
      "scrcpy-server not found. Install scrcpy or set SCRCPY_SERVER_PATH environment variable."
    )
  }

  const existing = sessions.get(s)
  const existingActive = existing !== undefined && hasActiveSession(s)
  // Audio tools keep a dropped session's options too, so a long automation
  // keeps its frame size and screen-awake settings. They are read here, in the
  // queue, so a restart queued ahead of this one is not undone.
  const inherited = existing && (existingActive || audioUser !== undefined)
    ? existing.options
    : undefined
  const wanted = mergeSessionOptions(inherited, options)

  if (existing && existingActive) {
    const optionsMatch = sessionOptionsMatch(existing.options, wanted)
    const audioReady = audioUser === undefined || existing.audioAvailable
    if (optionsMatch && audioReady) return existing
  }
  if (existing) {
    // A dropped control socket does not end the audio stream, so a session
    // that looks inactive can still be feeding a recording.
    const users = listAudioUsers(s, audioUser)
    if (users.length > 0) throw audioRestartRefusal(s, users)

    // A caller asked for different options, or the old connection dropped.
    // Either way its host and device resources must be released before the
    // replacement starts.
    await closeSession(s, existing)
  }

  return launchSessionImpl(s, wanted, serverPath)
}

async function launchSession(
  s: string,
  wanted: ScrcpySessionOptions,
  serverPath: string
): Promise<ScrcpySession> {
  const useLauncher = launcherEnabled() && await pushLauncher(s)
  let launched: LaunchedServer
  try {
    launched = await launchAndConnect(s, serverPath, wanted, useLauncher ? "launcher" : "direct")
  } catch (err) {
    if (!(err instanceof LaunchError && err.launcherFailed)) {
      throw err
    }
    console.error(
      `[scrcpy] The launcher did not start the server on ${s}, retrying without it:`,
      err.message
    )
    launched = await launchAndConnect(s, serverPath, wanted, "direct")
  }
  const { port, scid, serverProcess, socket, launch } = launched
  const version = detectScrcpyVersion()

  let session: ScrcpySession | null = null
  let audioSocket: net.Socket | null = null
  try {
    // In forward tunnel mode the server accepts sockets in order:
    // video, then audio, then control. It only sends device metadata AFTER all
    // sockets have been accepted. So we must connect every requested socket
    // before attempting to read the metadata from the video socket.
    if (wanted.audio) {
      let lastAudioError: Error | null = null
      const audioConnectDeadline = Date.now() + 5000
      while (Date.now() < audioConnectDeadline) {
        try {
          const remaining = audioConnectDeadline - Date.now()
          if (remaining <= 0) break
          audioSocket = await connectToServer(port, remaining)
          break
        } catch (err) {
          lastAudioError = err as Error
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
      }
      if (audioSocket) {
        audioSocket.pause()
      } else {
        console.error(
          `[scrcpy] Failed to connect audio socket on port ${port} for device ${s}:` +
            ` ${lastAudioError?.message ?? "timeout"}`
        )
      }
    }

    let controlSocket: net.Socket | null = null
    let lastControlError: Error | null = null
    const controlConnectDeadline = Date.now() + 5000
    while (Date.now() < controlConnectDeadline) {
      try {
        const remaining = controlConnectDeadline - Date.now()
        if (remaining <= 0) break
        controlSocket = await connectToServer(port, remaining)
        break
      } catch (err) {
        lastControlError = err as Error
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }

    if (!controlSocket) {
      socket.destroy()
      audioSocket?.destroy()
      throw new Error(
        `Failed to connect control socket on port ${port} for device ${s} within timeout`,
        { cause: lastControlError }
      )
    }

    // The native display resolution (from `wm size`) is the coordinate space
    // callers work in (matching ui_dump / ui_find_element / `input tap`), and
    // is independent of the video stream — read it up front so it is available
    // even if the video stream never comes up.
    const networkTransport = await isNetworkTransport(s)
    let nativeSize: { width: number; height: number } | null = null
    try {
      nativeSize = await getScreenSize(s)
    } catch (err) {
      console.error(
        `[scrcpy] Could not read native size for ${s} via wm size:`,
        (err as Error).message
      )
    }

    // Now that both sockets are connected, the server will proceed
    // to send device metadata on the video socket. We must consume these
    // bytes off the socket regardless so the h264 stream isn't corrupted,
    // but the width/height here are the *downscaled encoder frame* size
    // (e.g. 576x1024 at max_size=1024), NOT the device's native resolution.
    // The header layout depends on the server version (see videoMetaLayout).
    //
    // If metadata never arrives (e.g. the device/emulator has no usable h264
    // encoder, as on CI's swiftshader emulator) we don't hard-fail the whole
    // session: control still works over the control socket, and screenshots
    // fall back to `adb screencap`. We degrade to a video-less session instead.
    let videoAvailable = true
    let frameSize: { width: number; height: number }
    let overflow: Buffer = Buffer.alloc(0)
    try {
      const meta = await receiveDeviceMeta(socket, port, videoMetaLayout(version))
      frameSize = { width: meta.width, height: meta.height }
      overflow = meta.overflow
    } catch (err) {
      videoAvailable = false
      // Without device metadata there is no encoder frame size; fall back to
      // the native size so coordinates map 1:1 (input helpers won't downscale).
      frameSize = nativeSize ?? { width: 0, height: 0 }
      console.error(
        `[scrcpy] Device metadata not received for ${s}; continuing without ` +
          `video (screenshots will use adb screencap):`,
        (err as Error).message
      )
      // The video socket is unusable for streaming now; stop reading from it.
      socket.destroy()
    }

    let audioAvailable = false
    let audioCodec: "raw" | null = null
    let audioOverflow: Buffer = Buffer.alloc(0)
    if (audioSocket) {
      try {
        const audioMeta = await receiveAudioHeader(audioSocket, port)
        audioOverflow = audioMeta.overflow
        if (audioMeta.header.kind === "codec" && audioMeta.header.codec === "raw") {
          audioAvailable = true
          audioCodec = "raw"
        } else if (audioMeta.header.kind === "disabled") {
          console.error(
            `[scrcpy] Audio unavailable for ${s} (Android < 11 or capture failed); ` +
              `continuing without audio.`
          )
        } else if (audioMeta.header.kind === "error") {
          console.error(
            `[scrcpy] Audio configuration error for ${s}; continuing without audio.`
          )
        } else {
          console.error(
            `[scrcpy] Unknown audio header for ${s}: ` +
              `${(audioMeta.header as { id: number }).id?.toString(16) ?? "n/a"}; ` +
              `continuing without audio.`
          )
        }
      } catch (err) {
        console.error(
          `[scrcpy] Audio header read failed for ${s}:`,
          (err as Error).message
        )
      }
      if (!audioAvailable && audioSocket) {
        audioSocket.destroy()
        audioSocket = null
      }
    }

    // Fall back to the frame size for native coords only if `wm size` failed
    // AND we have a real frame size; otherwise coordinates are 1:1 with frame.
    if (!nativeSize) {
      nativeSize = videoAvailable ? frameSize : { width: 0, height: 0 }
    }

    // `wm size` is in the display's natural orientation, the frame in its
    // current one. Without this a session started in landscape would scale x
    // and y by different factors and send touches to the wrong place.
    nativeSize = orientToFrame(nativeSize, frameSize)

    // The scrcpy touch protocol requires the touch message's screenSize to
    // EXACTLY equal the video frame size; a mismatch makes the server's
    // PositionMapper silently drop the event. But callers (and ui_dump /
    // ui_find_element / `input tap`) work in NATIVE display coordinates. So we
    // expose the native size as `screenSize` (the coordinate space callers
    // use) and keep the frame size as `frameSize`; the input helpers scale
    // native coords into frame space before sending. max_size preserves aspect
    // ratio, so this is a single uniform scale on both axes.
    console.error(
      `[scrcpy] Frame size ${frameSize.width}x${frameSize.height}, native size ` +
        `${nativeSize.width}x${nativeSize.height}` +
        (videoAvailable ? "" : " (video unavailable)") +
        (audioAvailable ? " (audio raw)" : wanted.audio ? " (audio unavailable)" : "")
    )

    session = {
      serial: s,
      scid,
      port,
      controlSocket,
      videoSocket: videoAvailable ? socket : null,
      audioSocket: audioAvailable ? audioSocket : null,
      videoProcess: null,
      frameBuffer: null,
      screenSize: nativeSize,
      frameSize,
      videoAvailable,
      audioAvailable,
      audioCodec,
      clipboardContent: null,
      options: wanted,
      networkTransport,
    }

    const currentSession = session
    sessions.set(s, currentSession)

    // Drain audio from now on, including while the first video frame is pending,
    // so a sink attached when the session is ready gets only current sound.
    if (audioAvailable && audioSocket) {
      startAudioHub(s, audioSocket, audioOverflow, packetLayout(version))
    }

    // Wait for the first video frame before considering the session ready.
    // This ensures the scrcpy server's Controller has received the
    // onNewVirtualDisplay callback (which sets up the PositionMapper for
    // touch coordinate mapping). Without this, touch events sent before the
    // PositionMapper is initialized are silently discarded by the server.
    if (videoAvailable) {
      // A server that dies while configuring the encoder closes the video
      // socket without ffmpeg noticing, so the first-frame wait would run out
      // its timeout and hand back a dead session. Stop waiting when it exits.
      const exitWatch = watchServerExit(serverProcess)
      try {
        await Promise.race([
          startVideoStream(currentSession, socket, packetLayout(version), overflow),
          exitWatch.exited,
        ])
      } catch (err) {
        // If the video stream fails to produce a frame, the session is still
        // usable for non-vision tools (key events, text input, etc.)
        const msg = `[scrcpy] Video stream failed for ${s}, session partially ready:`
        console.error(msg, (err as Error).message)
      } finally {
        exitWatch.dispose()
      }
      const exit = serverProcess.exit
      if (exit && !currentSession.frameBuffer) {
        throw new Error(
          formatServerExitAfterConnect({ stderr: serverProcess.stderr, exit }, launch)
        )
      }
    }

    controlSocket.on("close", () => {
      currentSession.controlSocket = null
    })

    controlSocket.on("error", (err) => {
      console.error(`[scrcpy] Control socket error for ${s}:`, err.message)
      currentSession.controlSocket = null
    })

    startDeviceMessageHandler(currentSession)

    return currentSession
  } catch (err) {
    // A stored session may already have been closed by stopAllSessions(),
    // which removed its forwarding; adb may have given that port out since.
    let ownPort: number | null = port
    if (session) {
      if (session.videoProcess) {
        const decoder = session.videoProcess
        session.videoProcess = null
        stopDecoder(decoder)
      }
      session.controlSocket?.destroy()
      if (sessions.get(s) === session) sessions.delete(s)
      ownPort = session.port
      session.port = null
    }
    socket.destroy()
    audioSocket?.destroy()
    stopAudioHub(s)
    // Removing the forwarding is quick even when the device is slow, so it is
    // done before killServer and not left behind if the client kills us.
    if (ownPort !== null) await removePortForwarding(s, ownPort)
    await killServer(s, scid)
    throw err
  }
}

const DECODER_STOP_GRACE_MS = 2000

/**
 * Stops a video decoder. ffmpeg only acts on SIGTERM between reads, and a
 * decoder whose stream has stopped is blocked in a read that never returns:
 * kill() alone left it running for as long as the MCP server lived, one per
 * stopped session. Closing its input gives it end of stream, which it exits
 * on at once; SIGKILL covers one that still has not exited after graceMs.
 */
export function stopDecoder(proc: ChildProcess, graceMs = DECODER_STOP_GRACE_MS): void {
  if (proc.exitCode !== null || proc.signalCode !== null) return

  const timer = setTimeout(() => {
    if (proc.exitCode === null && proc.signalCode === null) {
      console.error(`[scrcpy] ffmpeg did not exit within ${graceMs}ms, killing it`)
      proc.kill("SIGKILL")
    }
  }, graceMs)
  timer.unref()
  proc.once("exit", () => clearTimeout(timer))

  proc.stdin?.destroy()
  proc.kill()
}

export async function stopSession(serial: string): Promise<boolean> {
  const s = await resolveSerial(serial)
  return queueSessionOperation(s, async () => {
    const session = sessions.get(s)
    if (!session) return false
    await closeSession(s, session)
    return true
  })
}

/**
 * Stops every session, for the server's shutdown. Takes the serials as they
 * are stored: resolving them again would ask adb about devices that may be
 * gone (a Wi-Fi device out of reach, an unplugged one). No session can start
 * once this has begun. A start already under way has set up its port
 * forwarding but is not stored yet: as each one settles, without waiting for
 * the others, the session it returned is stopped too, and one that failed has
 * undone its own forwarding.
 */
export async function stopAllSessions(): Promise<void> {
  refusingStarts = true
  const closes: Promise<void>[] = []
  const closing = new Set<ScrcpySession>()
  const closeOnce = (session: ScrcpySession) => {
    if (closing.has(session)) return
    closing.add(session)
    closes.push(closeSession(session.serial, session))
  }
  const closeStored = () => {
    for (const session of sessions.values()) closeOnce(session)
  }
  closeStored()
  await Promise.allSettled(Array.from(pendingStarts, (start) => start.then((session) => {
    closeOnce(session)
    closeStored()
  })))
  const results = await Promise.allSettled(closes)
  for (const result of results) {
    if (result.status === "rejected") {
      console.error("[scrcpy] Stopping a session at shutdown failed:", result.reason)
    }
  }
}

/** Stops a session and undoes its forwarding. Exported for tests. */
export async function closeSession(s: string, session: ScrcpySession): Promise<void> {
  if (session.videoSocket) {
    session.videoSocket.destroy()
    session.videoSocket = null
  }

  if (session.audioSocket) {
    session.audioSocket.destroy()
    session.audioSocket = null
  }

  if (session.controlSocket) {
    session.controlSocket.destroy()
    session.controlSocket = null
  }

  if (session.videoProcess) {
    const decoder = session.videoProcess
    session.videoProcess = null
    stopDecoder(decoder)
  }

  stopAudioHub(s)

  // The forwarding lives in the host's adb server, so removing it is quick
  // even when the device is slow to answer; done first, it is not left behind
  // when the client kills this process mid-shutdown. Clear the port before the
  // await so a second close cannot remove a port adb has since reused.
  const port = session.port
  session.port = null
  if (port !== null) await removePortForwarding(s, port)

  await killServer(s, session.scid)

  // A start that replaced this session may already have stored its successor.
  if (sessions.get(s) === session) sessions.delete(s)
}
