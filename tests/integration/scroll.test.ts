import { describe, it, expect, beforeAll, afterAll } from "vitest"
import {
  connectClient,
  disconnectClient,
  callTool,
  parseResult,
  expectActionOk,
  readScreen,
  stopSessionOrFail,
} from "./mcp-client.js"

// Regression coverage for the scroll direction: positive dy must reveal the
// content below (the list moves up) and negative dy the content above, through
// a session and through the ADB fallback alike. Both paths used to scroll the
// opposite way, and `scroll` reports success either way, so each case reads
// where the rows of a list sit before and after.
//
// The list is Settings' "All apps" page, not its home page. Android 11 puts a
// suggestion card above the home page's rows once the device is a few days old,
// so what is on screen there depends on the age of CI's cached emulator. This
// list is also long enough to show a scroll that goes too far: one that moves
// more than a screen leaves no row to compare.

// NEW_TASK | CLEAR_TASK: start at the top of the list, whatever page was open.
const OPEN_APP_LIST =
  "am start -W -f 0x10008000 -a android.settings.MANAGE_ALL_APPLICATIONS_SETTINGS"
const LIST_SETTLE_MS = 15000
// Well under what one wheel step or one fallback swipe moves the list.
const MIN_SHIFT_PX = 30

interface Row {
  text: string
  bounds: string
  tapY: number
}

/**
 * Whether a row is on screen. uiautomator reports a row scrolled out of view
 * with empty bounds, "[0,0][0,0]", so its tapY of 0 would count as a position:
 * on a Nokia 8 Sirocco the first row below the fold moved from 0 to 2348 and
 * outweighed the -84 every visible row moved, reading as a scroll the wrong way.
 */
function onScreen(row: Row): boolean {
  const m = row.bounds.match(/\[\d+,(\d+)\]\[\d+,(\d+)\]/)
  return m !== null && Number(m[2]) > Number(m[1])
}

interface SessionInfo {
  status: string
  message?: string
  videoAvailable: boolean
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor<T>(
  description: string,
  timeoutMs: number,
  probe: () => Promise<T | undefined>
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await probe()
    if (value !== undefined) return value
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}`)
    await sleep(250)
  }
}

async function titleRows(): Promise<Row[]> {
  const found = await readScreen("ui_find_element", {
    resourceId: "android:id/title",
  }) as { elements: Row[] }
  return found.elements.filter((row) => row.text.length > 0 && onScreen(row))
}

async function openAppList(): Promise<void> {
  const result = await callTool("shell_exec", { command: OPEN_APP_LIST })
  expect(result.isError, `shell_exec failed: ${JSON.stringify(result.content)}`).toBeFalsy()
  const { output, exitCode } = result.structuredContent as {
    output: string
    exitCode: number | null
  }
  expect(exitCode, `could not open the app list: ${output}`).toBe(0)
  expect(output, "could not open the app list").not.toMatch(/^Error/m)
}

/**
 * Each row title's y, once two reads in a row agree: the list fills in after the
 * page opens and keeps moving for a moment after a scroll (a fling). Two apps
 * can share a name, and those rows cannot be told apart, so they are left out.
 */
async function settledRows(): Promise<Map<string, number>> {
  let previous = ""
  return waitFor("the app list to stop moving", LIST_SETTLE_MS, async () => {
    const rows = await titleRows()
    const key = rows.map((row) => `${row.text}@${row.tapY}`).join("|")
    const settled = rows.length > 0 && key === previous
    previous = key
    if (!settled) return undefined
    const unique = rows.filter((row) => rows.filter(({ text }) => text === row.text).length === 1)
    return new Map(unique.map((row) => [row.text, row.tapY]))
  })
}

/** How far the rows seen both times moved, on average: negative is up. */
function shift(before: Map<string, number>, after: Map<string, number>): number {
  const moves = [...before]
    .filter(([text]) => after.has(text))
    .map(([text, y]) => after.get(text)! - y)
  if (moves.length === 0) throw new Error("no row stayed on screen across the scroll")
  return moves.reduce((sum, move) => sum + move, 0) / moves.length
}

describe("Scroll direction", () => {
  let point: { x: number; y: number }

  beforeAll(async () => {
    await connectClient()
    await callTool("screen_on")
    const info = parseResult(await callTool("device_info")) as {
      screenWidth: number
      screenHeight: number
    }
    point = { x: Math.round(info.screenWidth / 2), y: Math.round(info.screenHeight * 0.6) }
  }, 60000)

  afterAll(async () => {
    try {
      await callTool("key_event", { keycode: "HOME" })
      await stopSessionOrFail()
    } finally {
      await disconnectClient()
    }
  }, 30000)

  /**
   * From the top of the list: dy=1 moves the rows up, then dy=-1 brings them
   * back down. `source` pins the path: a session whose send fails falls back
   * to ADB, which would otherwise pass the session case too.
   */
  async function checkDirection(source: "scrcpy" | "adb"): Promise<void> {
    const scroll = async (dy: number): Promise<void> => {
      const result = expectActionOk(await callTool("scroll", { ...point, dx: 0, dy })) as {
        source?: string
      }
      expect(result.source, `scroll dy=${dy} went through the wrong path`).toBe(source)
    }

    await openAppList()
    const atTop = await settledRows()

    await scroll(1)
    const scrolledDown = await settledRows()
    expect(shift(atTop, scrolledDown), "dy=1 should reveal the rows below").toBeLessThan(-MIN_SHIFT_PX)

    await scroll(-1)
    const scrolledUp = await settledRows()
    expect(shift(scrolledDown, scrolledUp), "dy=-1 should reveal the rows above").toBeGreaterThan(MIN_SHIFT_PX)
  }

  it("scrolls the documented way through the ADB fallback", async () => {
    await stopSessionOrFail()
    await checkDirection("adb")
  })

  it("scrolls the documented way through a session", async ({ skip }) => {
    const session = parseResult(await callTool("start_session")) as SessionInfo
    expect(session.status, `start_session failed: ${session.message}`).toBe("connected")
    // Scroll events are mapped onto the video frame, so a device that cannot
    // produce one (CI's software-rendered emulator) has nothing to check here.
    skip(!session.videoAvailable, "no video stream on this device")
    await checkDirection("scrcpy")
  })
})
