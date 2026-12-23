export const ADB_PATH = process.env.ADB_PATH || "adb"

export const DEFAULT_TIMEOUT = 30000

// Copying a file or installing an APK takes as long as its size and the
// connection need, so these get far more than the default.
export const TRANSFER_TIMEOUT = 600000

export const SCRCPY_SERVER_PATH_LOCAL = "/data/local/tmp/scrcpy-server.jar"

// The launcher that starts the server with its options in an environment
// variable rather than on the command line (see launcher/ScrcpyMcpLauncher.java).
export const SCRCPY_LAUNCHER_PATH_LOCAL = "/data/local/tmp/scrcpy-mcp-launcher.jar"
export const SCRCPY_LAUNCHER_CLASS = "ScrcpyMcpLauncher"
export const SCRCPY_LAUNCHER_ARGS_ENV = "SCRCPY_MCP_ARGS"

export const SCRCPY_SERVER_VERSION = process.env.SCRCPY_SERVER_VERSION || "3.3.4"

/**
 * scrcpy Control Message Types (v3.x)
 *
 * These are the message type identifiers sent over the control socket to the
 * scrcpy server running on the Android device. Each control message starts
 * with a single byte indicating the message type, followed by type-specific
 * payload data.
 *
 * Reference: https://github.com/Genymobile/scrcpy/blob/master/app/src/control_msg.h
 */
export const CONTROL_MSG_TYPE_INJECT_KEYCODE = 0
export const CONTROL_MSG_TYPE_INJECT_TEXT = 1
export const CONTROL_MSG_TYPE_INJECT_TOUCH_EVENT = 2
export const CONTROL_MSG_TYPE_INJECT_SCROLL_EVENT = 3
export const CONTROL_MSG_TYPE_BACK_OR_SCREEN_ON = 4
export const CONTROL_MSG_TYPE_EXPAND_NOTIFICATION_PANEL = 5
export const CONTROL_MSG_TYPE_EXPAND_SETTINGS_PANEL = 6
export const CONTROL_MSG_TYPE_COLLAPSE_PANELS = 7
export const CONTROL_MSG_TYPE_GET_CLIPBOARD = 8
export const CONTROL_MSG_TYPE_SET_CLIPBOARD = 9
export const CONTROL_MSG_TYPE_SET_DISPLAY_POWER = 10
export const CONTROL_MSG_TYPE_ROTATE_DEVICE = 11
export const CONTROL_MSG_TYPE_UHID_CREATE = 12
export const CONTROL_MSG_TYPE_UHID_INPUT = 13
export const CONTROL_MSG_TYPE_UHID_DESTROY = 14
export const CONTROL_MSG_TYPE_OPEN_HARD_KEYBOARD_SETTINGS = 15
export const CONTROL_MSG_TYPE_START_APP = 16
export const CONTROL_MSG_TYPE_RESET_VIDEO = 17

export const DEVICE_MSG_TYPE_CLIPBOARD = 0
export const DEVICE_MSG_TYPE_ACK_CLIPBOARD = 1

/** ACK_CLIPBOARD is a fixed 9 bytes: the type byte plus a 64-bit sequence. */
export const DEVICE_MSG_ACK_CLIPBOARD_SIZE = 9

/**
 * Touch Event Actions
 *
 * Android MotionEvent action codes used in INJECT_TOUCH_EVENT messages.
 * These correspond to the standard Android touch event phases.
 *
 * - ACTION_DOWN: Finger/pointer has touched the screen
 * - ACTION_UP: Finger/pointer has lifted from the screen
 * - ACTION_MOVE: Finger/pointer is moving while touching the screen
 */
export const ACTION_DOWN = 0
export const ACTION_UP = 1
export const ACTION_MOVE = 2

/**
 * Display Power Modes
 *
 * Used with SET_DISPLAY_POWER to turn the display panel on or off.
 * This does not wake a sleeping device: that takes KEYCODE_WAKEUP.
 */
export const DISPLAY_POWER_MODE_OFF = 0
export const DISPLAY_POWER_MODE_ON = 1

/**
 * Common Android Keycodes
 *
 * These are frequently used Android KeyEvent codes for INJECT_KEYCODE messages.
 * Full list: https://developer.android.com/reference/android/view/KeyEvent
 *
 * - KEYCODE_HOME (3): Home button - returns to launcher
 * - KEYCODE_BACK (4): Back button - navigates back
 * - KEYCODE_VOLUME_UP (24): Volume up
 * - KEYCODE_VOLUME_DOWN (25): Volume down
 * - KEYCODE_POWER (26): Power button - toggles screen on/off
 * - KEYCODE_WAKEUP (224): Wakes the device, does nothing if it is awake
 * - KEYCODE_ENTER (66): Enter/Return key
 * - KEYCODE_MENU (82): Menu button (legacy)
 */
export const KEYCODE_HOME = 3
export const KEYCODE_BACK = 4
export const KEYCODE_VOLUME_UP = 24
export const KEYCODE_VOLUME_DOWN = 25
export const KEYCODE_POWER = 26
export const KEYCODE_WAKEUP = 224
export const KEYCODE_ENTER = 66
export const KEYCODE_MENU = 82

/**
 * Maximum text length for INJECT_TEXT messages, in UTF-8 bytes
 *
 * scrcpy limits text injection to 300 bytes to prevent excessively large
 * messages on the control socket. Do not split longer text into several
 * messages: many in a row lose characters.
 */
export const TEXT_MAX_LENGTH = 300

/**
 * The most text, in UTF-8 bytes, that input_text types with a session; it
 * pastes longer text
 *
 * Android drops key presses that wait too long. A native text field on a
 * Galaxy A04e took about 25 characters per second and lost the end of 290 bytes.
 */
export const TEXT_PASTE_THRESHOLD = 100

export const JPEG_SOI = 0xffd8
export const JPEG_EOI = 0xffd9

export const MAX_JPEG_BUFFER_SIZE = 10 * 1024 * 1024

export const MAX_CLIPBOARD_BYTES = 1024 * 1024

/**
 * The most clipboard text the scrcpy server sends in one message: its device
 * messages are capped at 256 KiB, minus the type byte and the 4-byte length
 * (DeviceMessageWriter.CLIPBOARD_TEXT_MAX_LENGTH, the same in 3.3.4, 4.1 and
 * 5.0.1). Longer text is cut without any signal, backing off up to 3 bytes so
 * no UTF-8 character is split.
 */
export const SCRCPY_CLIPBOARD_TEXT_MAX_BYTES = (1 << 18) - 5

/**
 * The most clipboard text the scrcpy client sends to the device in one message:
 * 256 KiB minus the 14 bytes before the text (CLIPBOARD_TEXT_MAX_LENGTH in
 * control_msg.h, the same in 1.25, 3.3.4 and 4.1).
 */
export const SCRCPY_SET_CLIPBOARD_TEXT_MAX_BYTES = (1 << 18) - 14

/**
 * Clipboard Copy Keys
 *
 * Used with GET_CLIPBOARD to optionally trigger a copy or cut before reading.
 */
export const CLIPBOARD_COPY_KEY_NONE = 0
export const CLIPBOARD_COPY_KEY_COPY = 1
export const CLIPBOARD_COPY_KEY_CUT = 2

/**
 * scrcpy handshake protocol constants for the video socket.
 *
 * In forward tunnel mode with send_dummy_byte=true, send_device_meta=true,
 * send_codec_meta=true, the video socket receives (after the dummy byte
 * which is consumed during connection verification):
 *   Device name: 64 bytes (offset 0..63)
 *   Codec ID:    4 bytes u32be (offset 64..67)
 *   Width:       4 bytes u32be (offset 68..71)
 *   Height:      4 bytes u32be (offset 72..75)
 * Total after dummy byte: 76 bytes
 */
export const DEVICE_META_SIZE = 76
export const DEVICE_NAME_OFFSET = 0
export const VIDEO_WIDTH_OFFSET = 68
export const VIDEO_HEIGHT_OFFSET = 72

/*
 * scrcpy 4.0 replaced send_codec_meta with send_stream_meta. Its header adds
 * a 4-byte session-meta flags field between the codec ID and the dimensions:
 *   Device name: 64 bytes (offset 0..63)
 *   Codec ID:    4 bytes u32be (offset 64..67)
 *   Flags:       4 bytes u32be (offset 68..71)
 *   Width:       4 bytes u32be (offset 72..75)
 *   Height:      4 bytes u32be (offset 76..79)
 * Total after dummy byte: 80 bytes
 */
export const V4_DEVICE_META_SIZE = 80
export const V4_VIDEO_WIDTH_OFFSET = 72
export const V4_VIDEO_HEIGHT_OFFSET = 76

/**
 * scrcpy audio socket. Identical in 3.x and 4.x: the header is 4 bytes holding
 * the codec id and nothing else — audio never carries width/height, and did not
 * gain the session-meta field video got in 4.0. The dummy byte and the 64-byte
 * device name go to the FIRST socket only, which is the video socket whenever
 * video is enabled, so the audio socket starts directly at this header.
 */
export const AUDIO_HEADER_SIZE = 4

export const AUDIO_CODEC_ID_RAW = 0x00726177
export const AUDIO_CODEC_ID_OPUS = 0x6f707573
export const AUDIO_CODEC_ID_AAC = 0x00616163
export const AUDIO_CODEC_ID_FLAC = 0x666c6163

/** Sentinels the server writes in place of a codec id (writeDisableStream). */
export const AUDIO_STREAM_DISABLED = 0x00000000
export const AUDIO_STREAM_CONFIG_ERROR = 0x00000001

/** Raw capture format, fixed by the server's AudioConfig. */
export const AUDIO_SAMPLE_RATE = 48000
export const AUDIO_CHANNELS = 2
// The same two channels as an FFmpeg channel layout, for ffplay: FFmpeg 7+
// dropped the raw demuxers' `channels` option, so ffplay rejects `-ac 2`.
export const AUDIO_CHANNEL_LAYOUT = "stereo"
export const AUDIO_SAMPLE_FORMAT = "s16le"
export const AUDIO_BYTES_PER_SAMPLE = 2

export const AUDIO_HEADER_TIMEOUT_MS = 5000
