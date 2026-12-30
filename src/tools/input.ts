import { McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"
import { execAdbShell, resolveSerial, getDeviceProperty, shellQuote } from "../utils/adb.js"
import {
  detectScrcpyVersion,
  getSession,
  hasActiveSession,
  keyEventViaScrcpy,
  sendControlMessage,
  serializeInjectText,
  serializeInjectTouchEvent,
  serializeInjectScrollEvent,
  scrollRange,
  setClipboardViaScrcpy,
} from "../utils/scrcpy.js"
import {
  ACTION_DOWN,
  ACTION_UP,
  ACTION_MOVE,
  SCRCPY_SET_CLIPBOARD_TEXT_MAX_BYTES,
  TEXT_PASTE_THRESHOLD,
} from "../utils/constants.js"

const KEYCODE_MAP: Record<string, number> = {
  HOME: 3,
  BACK: 4,
  CALL: 5,
  END_CALL: 6,
  VOLUME_UP: 24,
  VOLUME_DOWN: 25,
  POWER: 26,
  CAMERA: 27,
  ENTER: 66,
  DELETE: 67,
  TAB: 61,
  MENU: 82,
  APP_SWITCH: 187,
  DPAD_UP: 19,
  DPAD_DOWN: 20,
  DPAD_LEFT: 21,
  DPAD_RIGHT: 22,
  DPAD_CENTER: 23,
  WAKEUP: 224,
  SLEEP: 223,
  MEDIA_PLAY_PAUSE: 85,
  MEDIA_NEXT: 87,
  MEDIA_PREVIOUS: 88,
  BRIGHTNESS_UP: 221,
  BRIGHTNESS_DOWN: 220,
  NOTIFICATION: 83,
  SEARCH: 84,
  SPACE: 62,
  ESCAPE: 111,
  FORWARD_DEL: 112,
  MOVE_HOME: 122,
  MOVE_END: 123,
  PAGE_UP: 92,
  PAGE_DOWN: 93,
  CUT: 277,
  COPY: 278,
  PASTE: 279,
  VOLUME_MUTE: 164,
  MEDIA_PLAY: 126,
  MEDIA_PAUSE: 127,
  MEDIA_STOP: 86,
}

const POINTER_ID_GENERIC_FINGER = BigInt(-2)

/**
 * The `input text` command that types `text`. Single quotes keep the device
 * shell from touching anything inside them; the double quotes used before
 * kept a backslash in front of every escaped character but $ ` " and \, so
 * "it's" typed as "it\'s". `input text` itself reads "%s" as a space.
 */
export function inputTextCommand(text: string): string {
  return `input text ${shellQuote(text.replace(/ /g, "%s"))}`
}

/**
 * A keycode number from a name in KEYCODE_MAP, with or without Android's
 * "KEYCODE_" prefix, or from a number.
 */
export function resolveKeycode(keycode: string | number): number {
  if (typeof keycode === "number") {
    return keycode
  }
  const upperKey = keycode.trim().toUpperCase().replace(/^KEYCODE_/, "")
  if (KEYCODE_MAP[upperKey] !== undefined) {
    return KEYCODE_MAP[upperKey]
  }
  const parsed = parseInt(keycode, 10)
  if (isNaN(parsed)) {
    throw new Error(`Unknown keycode: ${keycode}`)
  }
  return parsed
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const DEFAULT_LONG_PRESS_MS = 500
const LONG_PRESS_MARGIN_MS = 100
const SETTINGS_TIMEOUT_MS = 2000
// With a margin of 100 ms, a drag that moves for only 100 ms was not picked up.
const DRAG_HOLD_MARGIN_MS = 300
// Up to Android 11, `input draganddrop` does not see the device's long-press
// setting and always holds for Android's default time. A shorter setting must
// not take time from the move; a longer one still needs the longer gesture.
const OLD_DRAG_COMMAND_HOLD_MS = 400

async function readLongPressTimeout(serial: string): Promise<number> {
  try {
    const setting = await execAdbShell(serial, "settings get secure long_press_timeout", SETTINGS_TIMEOUT_MS)
    const timeout = Number(setting.trim())
    if (Number.isFinite(timeout) && timeout > 0) return timeout
  } catch {
    // A failed settings read must not prevent the gesture.
  }
  return DEFAULT_LONG_PRESS_MS
}

async function dragHold(serial: string): Promise<number> {
  return await readLongPressTimeout(serial) + DRAG_HOLD_MARGIN_MS
}

async function longPressHold(serial: string): Promise<number> {
  return await readLongPressTimeout(serial) + LONG_PRESS_MARGIN_MS
}

function sendTouchEvent(
  serial: string,
  action: number,
  x: number,
  y: number,
  width: number,
  height: number,
  pressure: number
): void {
  const msg = serializeInjectTouchEvent(
    action, POINTER_ID_GENERIC_FINGER, x, y, width, height, pressure
  )
  sendControlMessage(serial, msg)
}

// Callers pass NATIVE display coordinates (matching ui_dump / ui_find_element
// and `input tap`). The scrcpy touch protocol, however, requires the message's
// screenSize to exactly equal the downscaled video frame size, or the server
// silently drops the event. So scale native coords into frame space. max_size
// preserves aspect ratio and session.screenSize is kept in the frame's
// orientation, so the x and y factors are equal.
function nativeToFrame(
  serial: string,
  x: number,
  y: number
): { x: number; y: number; width: number; height: number } {
  const session = getSession(serial)
  if (!session) throw new Error(`No session for ${serial}`)
  const { width: nativeW, height: nativeH } = session.screenSize
  const { width: frameW, height: frameH } = session.frameSize
  return {
    x: Math.round((x * frameW) / nativeW),
    y: Math.round((y * frameH) / nativeH),
    width: frameW,
    height: frameH,
  }
}

async function tapViaScrcpy(serial: string, x: number, y: number): Promise<void> {
  const { x: fx, y: fy, width, height } = nativeToFrame(serial, x, y)

  sendTouchEvent(serial, ACTION_DOWN, fx, fy, width, height, 1.0)
  await sleep(10)
  sendTouchEvent(serial, ACTION_UP, fx, fy, width, height, 0.0)
}

async function swipeViaScrcpy(
  serial: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  duration: number,
  hold = 0
): Promise<void> {
  const start = nativeToFrame(serial, x1, y1)
  const end = nativeToFrame(serial, x2, y2)
  const { width, height } = start

  const steps = Math.max(2, Math.floor(duration / 16))
  const dx = (end.x - start.x) / steps
  const dy = (end.y - start.y) / steps
  const stepDelay = duration / steps

  sendTouchEvent(serial, ACTION_DOWN, start.x, start.y, width, height, 1.0)
  if (hold > 0) await sleep(hold)
  await sleep(stepDelay)

  for (let i = 1; i < steps; i++) {
    const x = Math.round(start.x + dx * i)
    const y = Math.round(start.y + dy * i)
    sendTouchEvent(serial, ACTION_MOVE, x, y, width, height, 1.0)
    await sleep(stepDelay)
  }

  sendTouchEvent(serial, ACTION_UP, end.x, end.y, width, height, 0.0)
}

async function longPressViaScrcpy(
  serial: string,
  x: number,
  y: number,
  duration: number
): Promise<void> {
  const { x: fx, y: fy, width, height } = nativeToFrame(serial, x, y)

  sendTouchEvent(serial, ACTION_DOWN, fx, fy, width, height, 1.0)
  await sleep(duration)
  sendTouchEvent(serial, ACTION_UP, fx, fy, width, height, 0.0)
}

/**
 * The wheel notches for a scroll of dx, dy (positive dx scrolls right, positive
 * dy scrolls down). Android's AXIS_HSCROLL is positive to the right, but its
 * AXIS_VSCROLL is positive for a wheel turned away from the user, which scrolls
 * up, so dy is negated.
 */
export function scrollWheelAmounts(dx: number, dy: number): { hScroll: number; vScroll: number } {
  return { hScroll: dx, vScroll: dy === 0 ? 0 : -dy }
}

/**
 * Where an ADB swipe for a scroll of dx, dy ends. The finger moves against the
 * scroll: scrolling down means dragging the content up.
 */
export function scrollSwipeEnd(
  x: number,
  y: number,
  dx: number,
  dy: number,
  distance: number
): { x: number; y: number } {
  return {
    x: Math.max(0, Math.round(x - dx * distance)),
    y: Math.max(0, Math.round(y - dy * distance)),
  }
}

async function scrollViaScrcpy(
  serial: string,
  x: number,
  y: number,
  dx: number,
  dy: number
): Promise<void> {
  const { x: fx, y: fy, width, height } = nativeToFrame(serial, x, y)
  const { hScroll, vScroll } = scrollWheelAmounts(dx, dy)
  const range = scrollRange(detectScrcpyVersion())

  sendControlMessage(
    serial,
    serializeInjectScrollEvent(fx, fy, width, height, hScroll, vScroll, range)
  )
}

// The scrcpy server presses the PASTE key only on Android 7 and later. On older
// versions it sets the clipboard and says nothing.
const PASTE_MIN_SDK = 24
const SDK_READ_TIMEOUT_MS = 2000

async function canPaste(serial: string, long: boolean): Promise<boolean> {
  try {
    const sdk = await getDeviceProperty(serial, "ro.build.version.sdk", SDK_READ_TIMEOUT_MS)
    if (!/^\d+$/.test(sdk.trim())) return long
    return Number(sdk) >= PASTE_MIN_SDK
  } catch {
    // Only long text keeps the existing paste fallback when the SDK is unknown.
    return long
  }
}

// Letters typed directly or via scrcpy v3.3.4 KeyComposition.java.
// Other non-ASCII characters can be silently dropped by the device key map.
const SCRCPY_TYPEABLE = "ÀÈÌÒÙàèìòùǸǹẀẁỲỳÁÉÍÓÚÝáéíóúýĆćĹĺŃńŔŕŚśŹźǴǵḈḉḰḱḾḿṔṕẂẃÂÊÎÔÛâêîôûĈĉĜĝĤĥĴĵŜŝŴŵŶŷẐẑÃÑÕãñõĨĩŨũẼẽỸỹÄËÏÖÜäëïöüÿŸḦḧẄẅẌẍẗçÇß"

async function inputTextViaScrcpy(serial: string, text: string): Promise<string> {
  const long = Buffer.byteLength(text, "utf8") > TEXT_PASTE_THRESHOLD
  const unmapped = (char: string) => char.charCodeAt(0) > 127 && !SCRCPY_TYPEABLE.includes(char)
  if ((long || Array.from(text).some(unmapped)) && await canPaste(serial, long)) {
    await setClipboardViaScrcpy(serial, text, true)
    return `Pasted (this replaced the device clipboard): "${text}"`
  }
  sendControlMessage(serial, serializeInjectText(text))
  const skipped = [...new Set(Array.from(text).filter(unmapped))].join("")
  return skipped ? `Sent: "${text}". Characters that may be missing: ${skipped}` : `Typed: "${text}"`
}

// Shared output schema for input/gesture tools: success, a message, and which
// path delivered the input (a session falls back to ADB when its send fails).
const actionOutputSchema = {
  success: z.boolean().describe("Whether the input action was dispatched to the device"),
  message: z.string().describe("Human-readable description of the action performed"),
  source: z.enum(["scrcpy", "adb"]).describe("Mechanism that delivered the input (scrcpy session or adb)"),
}

function actionOk(message: string, source: "scrcpy" | "adb") {
  return {
    content: [{ type: "text" as const, text: message }],
    structuredContent: { success: true, message, source },
  }
}

function actionError(message: string, extra: Record<string, unknown> = {}) {
  return {
    content: [{
      type: "text" as const,
      text: JSON.stringify({ error: true, message, ...extra }),
    }],
    isError: true as const,
  }
}

export function registerInputTools(server: McpServer): void {
  server.registerTool(
    "tap",
    {
      description: "Tap at the specified screen coordinates",
      inputSchema: {
        x: z.number().int().nonnegative().describe("X coordinate"),
        y: z.number().int().nonnegative().describe("Y coordinate"),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: actionOutputSchema,
      annotations: {
        title: "Tap Screen",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ x, y, serial }) => {
      try {
        const s = await resolveSerial(serial)

        if (hasActiveSession(s)) {
          try {
            await tapViaScrcpy(s, x, y)
            return actionOk(`Tapped at (${x}, ${y})`, "scrcpy")
          } catch (error) {
            const err = error as Error
            console.error(`[tap] scrcpy failed, falling back to ADB: ${err.message}`)
          }
        }

        await execAdbShell(s, `input tap ${x} ${y}`)
        return actionOk(`Tapped at (${x}, ${y})`, "adb")
      } catch (error) {
        const err = error as Error
        return actionError(err.message)
      }
    }
  )

  server.registerTool(
    "swipe",
    {
      description: "Perform a swipe gesture from one point to another",
      inputSchema: {
        x1: z.number().int().nonnegative().describe("Start X coordinate"),
        y1: z.number().int().nonnegative().describe("Start Y coordinate"),
        x2: z.number().int().nonnegative().describe("End X coordinate"),
        y2: z.number().int().nonnegative().describe("End Y coordinate"),
        duration: z.number().int().positive().optional().default(300).describe("Duration in milliseconds"),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: actionOutputSchema,
      annotations: {
        title: "Swipe Gesture",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ x1, y1, x2, y2, duration, serial }) => {
      try {
        const s = await resolveSerial(serial)

        if (hasActiveSession(s)) {
          try {
            await swipeViaScrcpy(s, x1, y1, x2, y2, duration)
            return actionOk(`Swiped from (${x1}, ${y1}) to (${x2}, ${y2}) in ${duration}ms`, "scrcpy")
          } catch (error) {
            const err = error as Error
            console.error(`[swipe] scrcpy failed, falling back to ADB: ${err.message}`)
          }
        }

        await execAdbShell(s, `input swipe ${x1} ${y1} ${x2} ${y2} ${duration}`)
        return actionOk(`Swiped from (${x1}, ${y1}) to (${x2}, ${y2}) in ${duration}ms`, "adb")
      } catch (error) {
        const err = error as Error
        return actionError(err.message)
      }
    }
  )

  server.registerTool(
    "long_press",
    {
      description: "Perform a long press at the specified coordinates. Without a duration, holds for the device's long-press time plus a 100 ms margin.",
      inputSchema: {
        x: z.number().int().nonnegative().describe("X coordinate"),
        y: z.number().int().nonnegative().describe("Y coordinate"),
        duration: z.number().int().positive().optional().describe("Duration in milliseconds. A value at or below the device's long-press time can act as a tap; omit it to use the device's long-press time plus 100 ms."),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: actionOutputSchema,
      annotations: {
        title: "Long Press",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ x, y, duration, serial }) => {
      try {
        const s = await resolveSerial(serial)
        const hold = duration ?? await longPressHold(s)

        if (hasActiveSession(s)) {
          try {
            await longPressViaScrcpy(s, x, y, hold)
            return actionOk(`Long pressed at (${x}, ${y}) for ${hold}ms`, "scrcpy")
          } catch (error) {
            const err = error as Error
            console.error(`[long_press] scrcpy failed, falling back to ADB: ${err.message}`)
          }
        }

        await execAdbShell(s, `input swipe ${x} ${y} ${x} ${y} ${hold}`)
        return actionOk(`Long pressed at (${x}, ${y}) for ${hold}ms`, "adb")
      } catch (error) {
        const err = error as Error
        return actionError(err.message)
      }
    }
  )

  server.registerTool(
    "drag_drop",
    {
      description: "Perform a drag and drop gesture from one point to another, holding at the start for the device's long-press time before moving. Without a session, uses input draganddrop on Android 8.0+ (API 26), which always holds for 400 ms up to Android 11, and a swipe that does not hold on older versions.",
      inputSchema: {
        startX: z.number().int().nonnegative().describe("Start X coordinate"),
        startY: z.number().int().nonnegative().describe("Start Y coordinate"),
        endX: z.number().int().nonnegative().describe("End X coordinate"),
        endY: z.number().int().nonnegative().describe("End Y coordinate"),
        duration: z.number().int().positive().optional().default(300).describe("Time spent moving in milliseconds; the long-press hold is added to it. Without a session the move takes longer than this. Use 100 or more: a near-instant move does not drag"),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: actionOutputSchema,
      annotations: {
        title: "Drag and Drop",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ startX, startY, endX, endY, duration, serial }) => {
      try {
        const s = await resolveSerial(serial)
        const hold = await dragHold(s)

        if (hasActiveSession(s)) {
          try {
            await swipeViaScrcpy(s, startX, startY, endX, endY, duration, hold)
            return actionOk(`Dragged from (${startX}, ${startY}) to (${endX}, ${endY}) in ${duration}ms`, "scrcpy")
          } catch (error) {
            const err = error as Error
            console.error(`[drag_drop] scrcpy failed, falling back to ADB: ${err.message}`)
          }
        }

        const sdkStr = await getDeviceProperty(s, "ro.build.version.sdk")
        const sdkLevel = parseInt(sdkStr, 10)

        if (!isNaN(sdkLevel) && sdkLevel >= 26) {
          // Android 10 and later count the long-press hold as part of this duration.
          // Android 8 and 9 do not, and only move more slowly.
          const commandHold = sdkLevel < 31
            ? Math.max(hold, OLD_DRAG_COMMAND_HOLD_MS + DRAG_HOLD_MARGIN_MS)
            : hold
          const total = commandHold + duration
          await execAdbShell(s, `input draganddrop ${startX} ${startY} ${endX} ${endY} ${total}`)
          return actionOk(`Dragged from (${startX}, ${startY}) to (${endX}, ${endY}) in ${duration}ms`, "adb")
        }

        console.error(`[drag_drop] SDK ${sdkLevel} < 26, using swipe fallback`)
        await execAdbShell(s, `input swipe ${startX} ${startY} ${endX} ${endY} ${duration}`)
        return actionOk(`Dragged from (${startX}, ${startY}) to (${endX}, ${endY}) in ${duration}ms (swipe fallback)`, "adb")
      } catch (error) {
        const err = error as Error
        return actionError(err.message)
      }
    }
  )

  server.registerTool(
    "input_text",
    {
      description: "Type text into the currently focused input field. With a session on Android 7 or later, text over 100 UTF-8 bytes or containing non-ASCII characters other than supported accented letters is pasted, which replaces the device clipboard; read the field back to check it, since some apps block pasting.",
      inputSchema: {
        text: z.string().describe("Text to type"),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: actionOutputSchema,
      annotations: {
        title: "Type Text",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ text, serial }) => {
      try {
        const s = await resolveSerial(serial)

        if (hasActiveSession(s)) {
          // Not left to ADB, which would type part of it and run out of time.
          const bytes = Buffer.byteLength(text, "utf8")
          if (bytes > SCRCPY_SET_CLIPBOARD_TEXT_MAX_BYTES) {
            return actionError(
              `Text too long: ${bytes} bytes (max ${SCRCPY_SET_CLIPBOARD_TEXT_MAX_BYTES}). ` +
              "Nothing was entered; send it in several calls."
            )
          }
          try {
            return actionOk(await inputTextViaScrcpy(s, text), "scrcpy")
          } catch (error) {
            const err = error as Error
            console.error(`[input_text] scrcpy failed, falling back to ADB: ${err.message}`)
          }
        }

        await execAdbShell(s, inputTextCommand(text))
        return actionOk(`Typed: "${text}"`, "adb")
      } catch (error) {
        const err = error as Error
        return actionError(err.message)
      }
    }
  )

  server.registerTool(
    "key_event",
    {
      description: "Send a key event to the device. Supports keycodes like HOME, BACK, ENTER, DELETE, MOVE_HOME, MOVE_END, VOLUME_UP, etc. (Android's KEYCODE_ prefix is optional), or any Android keycode number.",
      inputSchema: {
        keycode: z.union([z.string(), z.number()]).describe("Keycode name (e.g., 'HOME', 'BACK') or numeric value"),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: actionOutputSchema,
      annotations: {
        title: "Send Key Event",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ keycode, serial }) => {
      let code: number
      try {
        code = resolveKeycode(keycode)
      } catch (error) {
        const err = error as Error
        return actionError(err.message, {
          hint: "Use a known keycode name (HOME, BACK, ENTER, VOLUME_UP, etc.) or a numeric value.",
        })
      }

      try {
        const s = await resolveSerial(serial)

        if (hasActiveSession(s)) {
          try {
            await keyEventViaScrcpy(s, code)
            return actionOk(`Sent key event: ${keycode} (${code})`, "scrcpy")
          } catch (error) {
            const err = error as Error
            console.error(`[key_event] scrcpy failed, falling back to ADB: ${err.message}`)
          }
        }

        await execAdbShell(s, `input keyevent ${code}`)
        return actionOk(`Sent key event: ${keycode} (${code})`, "adb")
      } catch (error) {
        const err = error as Error
        return actionError(err.message)
      }
    }
  )

  server.registerTool(
    "scroll",
    {
      description: "Scroll at the specified position, like a mouse wheel: positive dy reveals the content below, negative dy the content above. dx and dy count wheel notches: 1 is one notch, which moves a list by under a tenth to about a quarter of the screen depending on the page, and 5 is five. A session sends at most 16 at once (1 with scrcpy older than 3.3.1); without a session they become an ADB swipe of 100 px per notch.",
      inputSchema: {
        x: z.number().int().nonnegative().describe("X coordinate to scroll at"),
        y: z.number().int().nonnegative().describe("Y coordinate to scroll at"),
        dx: z.number().describe("Horizontal scroll amount (negative=left, positive=right: reveals the content to the right)"),
        dy: z.number().describe("Vertical scroll amount (negative=up, positive=down: reveals the content below)"),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: actionOutputSchema,
      annotations: {
        title: "Scroll",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ x, y, dx, dy, serial }) => {
      try {
        const s = await resolveSerial(serial)

        if (hasActiveSession(s)) {
          try {
            await scrollViaScrcpy(s, x, y, dx, dy)
            return actionOk(`Scrolled at (${x}, ${y}) with delta (${dx}, ${dy})`, "scrcpy")
          } catch (error) {
            const err = error as Error
            console.error(`[scroll] scrcpy failed, falling back to ADB: ${err.message}`)
          }
        }

        const duration = 300
        const distance = 100

        const end = scrollSwipeEnd(x, y, dx, dy, distance)

        await execAdbShell(s, `input swipe ${x} ${y} ${end.x} ${end.y} ${duration}`)
        return actionOk(`Scrolled at (${x}, ${y}) with delta (${dx}, ${dy})`, "adb")
      } catch (error) {
        const err = error as Error
        return actionError(err.message)
      }
    }
  )
}
