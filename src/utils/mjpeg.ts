import http from "http"
import { spawn, execFile, ChildProcess } from "child_process"
import { getLatestFrame, onFrameSizeChange } from "./scrcpy.js"
import { findFfplay } from "./ffmpeg.js"
import { describeExit, earlyExit, outputTail } from "./process.js"

// On some X11 servers (notably virtual/VM displays), SDL2 picks a GLX-capable
// visual for every window it creates regardless of renderer, and that visual
// silently fails to map (the ffplay window never appears, stuck at the SDL
// placeholder title/size). Forcing SDL to use the server's actual default
// visual avoids that broken path. Resolved lazily once and cached; any
// failure (non-Linux, no DISPLAY, xdpyinfo missing) just skips the override.
let x11VisualIdPromise: Promise<string | null> | null = null

function resolveX11VisualId(): Promise<string | null> {
  if (!x11VisualIdPromise) {
    x11VisualIdPromise = new Promise((resolve) => {
      if (process.platform !== "linux" || !process.env.DISPLAY) {
        resolve(null)
        return
      }
      execFile("xdpyinfo", (err, stdout) => {
        if (err) {
          resolve(null)
          return
        }
        const match = stdout.match(/default visual id:\s*(0x[0-9a-fA-F]+)/)
        resolve(match ? String(parseInt(match[1], 16)) : null)
      })
    })
  }
  return x11VisualIdPromise
}

interface MjpegEntry {
  server: http.Server
  clients: Map<http.ServerResponse, Buffer | null>
  intervalId: NodeJS.Timeout
  port: number
  viewerProcess: ChildProcess | null
}

const servers = new Map<string, MjpegEntry>()

function stopEntryViewer(entry: MjpegEntry): void {
  const viewer = entry.viewerProcess
  entry.viewerProcess = null
  if (viewer && !viewer.killed) viewer.kill()
}

const BOUNDARY = "scrcpy_frame"
const FRAME_INTERVAL_MS = 33 // ~30 fps

function mjpegPart(frame: Buffer): Buffer {
  const header = Buffer.from(
    `--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`
  )
  return Buffer.concat([header, frame, Buffer.from("\r\n")])
}

/**
 * Whether a Host header names the loopback interface. The server binds to
 * 127.0.0.1, but a browser doing DNS rebinding can send a request to it with
 * a non-loopback Host; checking the hostname (ignoring any port, for SSH
 * tunnels) blocks that.
 */
export function isAllowedMjpegHost(header: string | undefined): boolean {
  if (!header) return false
  let host = header.trim().toLowerCase()
  if (host.startsWith("[")) {
    const end = host.indexOf("]")
    if (end === -1) return false
    const suffix = host.slice(end + 1)
    if (suffix && !/^:\d+$/.test(suffix)) return false
    return host.slice(0, end + 1) === "[::1]"
  }
  const colon = host.indexOf(":")
  if (colon !== -1) {
    if (host.indexOf(":", colon + 1) !== -1 || !/^\d+$/.test(host.slice(colon + 1))) return false
    host = host.slice(0, colon)
  }
  return host === "127.0.0.1" || host === "localhost"
}

export async function startMjpegServer(serial: string, port: number): Promise<string> {
  if (servers.has(serial)) stopMjpegServer(serial)

  // The last frame accepted by each client's buffer. A full client is skipped
  // until it drains, then brought up to the newest frame instead of accumulating
  // every frame it missed.
  const clients = new Map<http.ServerResponse, Buffer | null>()

  const server = http.createServer((req, res) => {
    if (!isAllowedMjpegHost(req.headers.host)) {
      res.writeHead(403, { "Content-Type": "text/plain" })
      res.end("Forbidden")
      return
    }
    res.writeHead(200, {
      "Content-Type": `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
    })
    clients.set(res, null)
    res.on("close", () => clients.delete(res))
    // New frames only come when the screen changes, so a client that connects
    // to a still screen (a viewer reopened after a rotation, say) would wait
    // for one. Send it the current frame right away.
    res.flushHeaders()
    const frame = getLatestFrame(serial)
    if (frame) {
      try {
        res.write(mjpegPart(frame))
        clients.set(res, frame)
      } catch (err) {
        console.error(`[mjpeg] Failed to write to client for ${serial}:`, err)
      }
    }
  })

  // Wait for listen to succeed; reject immediately on bind error
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", reject)
      resolve()
    })
  })

  const intervalId = setInterval(() => {
    if (clients.size === 0) return
    const frame = getLatestFrame(serial)
    if (!frame) return

    let chunk: Buffer | null = null
    for (const [res, lastFrame] of clients) {
      if (res.writableNeedDrain || lastFrame === frame) continue
      chunk ??= mjpegPart(frame)
      try {
        res.write(chunk)
        clients.set(res, frame)
      } catch (err) {
        console.error(`[mjpeg] Failed to write to client for ${serial}:`, err)
        clients.delete(res)
      }
    }
  }, FRAME_INTERVAL_MS)

  // Runtime error handler (after successful bind)
  server.on("error", (err) => {
    console.error(`[mjpeg] Server error for ${serial}:`, err)
    clearInterval(intervalId)
    for (const res of clients.keys()) {
      try { res.end() } catch (e) {
        console.error(`[mjpeg] Failed to end client for ${serial}:`, e)
      }
    }
    server.close((closeErr) => {
      if (closeErr) console.error(`[mjpeg] Failed to close server for ${serial}:`, closeErr)
    })
    const entry = servers.get(serial)
    if (entry?.server === server) {
      servers.delete(serial)
      stopEntryViewer(entry)
    }
  })

  // A concurrent start may have published its own server while this one was
  // binding; replace it so neither is left unreachable by stopMjpegServer().
  if (servers.has(serial)) stopMjpegServer(serial)
  servers.set(serial, { server, clients, intervalId, port, viewerProcess: null })
  return `http://127.0.0.1:${port}`
}

// Open a native viewer window by pointing ffplay at the MJPEG HTTP stream we
// already serve for this session. We deliberately do NOT launch the real scrcpy
// client here: this device allows only a single screen-capture/H.264 encoder
// session at a time, so a second scrcpy server would evict the MCP's own session
// and break input/screenshots. ffplay instead consumes the already-decoded JPEG
// frames over HTTP, so there is exactly one encoder on the device and many
// consumers (screenshots, MJPEG clients, this window). MJPEG also sidesteps the
// timestamp-less raw-H.264 problems that made ffplay stall before: each part is
// a complete JPEG, displayed the moment it arrives.
// How long a new viewer is watched before it is reported as open. ffplay that
// cannot open a window, or cannot read the stream, exits well within this.
const VIEWER_STARTUP_GRACE_MS = 1000

export interface ViewerResult {
  opened: boolean
  /** Why no viewer is open, when opened is false. */
  reason?: string
}

/**
 * Whether there is a display for ffplay's window. On Linux that means an X11
 * or Wayland session: without one, SDL may still start ffplay on a fallback
 * driver (the console's KMS, say), where it runs with no window anyone sees,
 * so an exit check alone would report it as open. An explicit SDL_VIDEODRIVER
 * is trusted. Exported for tests.
 */
export function hasViewerDisplay(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (platform !== "linux") return true
  return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY || env.SDL_VIDEODRIVER)
}

export interface WindowPosition {
  left: number
  top: number
}

const VIEWER_TITLE = "scrcpy-mcp"

/**
 * The viewer windows in `xwininfo -root -tree` output, each with the position
 * to give ffplay's -left/-top to put a window where it is. That is the window
 * manager's frame, not the picture: the frame starts at the window's absolute
 * position minus its position inside the frame. A window that is a child of
 * the root (no window manager frame) has the two equal, and is placed by its
 * own position. Exported for tests.
 */
export function parseViewerWindows(tree: string): Array<{ id: string } & WindowPosition> {
  const line = new RegExp(
    `^\\s*(0x[0-9a-f]+) "${VIEWER_TITLE}":.*\\s\\d+x\\d+\\+(-?\\d+)\\+(-?\\d+)\\s+\\+(-?\\d+)\\+(-?\\d+)\\s*$`,
    "gm"
  )
  return [...tree.matchAll(line)].map((match) => {
    const [relX, relY, absX, absY] = match.slice(2).map(Number)
    const framed = relX !== absX || relY !== absY
    return {
      id: match[1],
      left: framed ? absX - relX : absX,
      top: framed ? absY - relY : absY,
    }
  })
}

function execText(command: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 2000 }, (err, stdout) => resolve(err ? null : stdout))
  })
}

/**
 * Where the viewer window of this ffplay process is, on X11, so a viewer
 * reopened after a rotation can go back there. Best effort: null without a
 * display, xwininfo or xprop, or when the window is not found.
 */
async function viewerWindowPosition(pid: number): Promise<WindowPosition | null> {
  if (process.platform !== "linux" || !process.env.DISPLAY) return null
  const tree = await execText("xwininfo", ["-root", "-tree"])
  if (!tree) return null
  for (const window of parseViewerWindows(tree)) {
    const owner = await execText("xprop", ["-id", window.id, "_NET_WM_PID"])
    if (owner?.match(/=\s*(\d+)/)?.[1] === String(pid)) {
      return { left: window.left, top: window.top }
    }
  }
  return null
}

// Viewer restarts per device, run one at a time: two rotations in a row must
// not leave two windows open.
const viewerRestarts = new Map<string, Promise<void>>()

/**
 * Reopen a device's viewer where it was, so ffplay sizes its window from the
 * current frame. ffplay sizes the window from its first frame and then keeps
 * it, so after a rotation it would letterbox the turned picture inside the
 * old window.
 */
function restartStreamViewer(serial: string): Promise<void> {
  const previous = viewerRestarts.get(serial) ?? Promise.resolve()
  const next = previous.then(async () => {
    const entry = servers.get(serial)
    const viewer = entry?.viewerProcess
    if (!entry || !viewer || viewer.killed) return
    const position = viewer.pid ? await viewerWindowPosition(viewer.pid) : null
    // The stream may have been stopped or restarted during the lookup; a
    // viewer reopened then would replace a live one or point at a closed URL.
    const unchanged = servers.get(serial) === entry && entry.viewerProcess === viewer
    if (!unchanged) return
    const result = await startStreamViewer(
      serial,
      `http://127.0.0.1:${entry.port}`,
      position ?? undefined
    )
    if (!result.opened) {
      console.error(`[viewer] Could not reopen the viewer for ${serial} after a rotation: ${result.reason}`)
    }
  })
  const settled = next.catch((error) => {
    console.error(`[viewer] Reopening the viewer for ${serial} failed:`, (error as Error).message)
  })
  viewerRestarts.set(serial, settled)
  void settled.then(() => {
    if (viewerRestarts.get(serial) === settled) viewerRestarts.delete(serial)
  })
  return settled
}

onFrameSizeChange((serial) => {
  void restartStreamViewer(serial)
})

export async function startStreamViewer(
  serial: string,
  url: string,
  position?: WindowPosition
): Promise<ViewerResult> {
  const entry = servers.get(serial)
  if (!entry) return { opened: false, reason: "no MJPEG stream for this device" }

  stopEntryViewer(entry)

  if (!hasViewerDisplay()) {
    return {
      opened: false,
      reason: "no display on this host (DISPLAY and WAYLAND_DISPLAY are unset)",
    }
  }

  // ffplay uses SDL, which can pick a broken default visual on virtual/VM X11
  // displays; reuse the resolved visual id if we have one.
  const visualId = await resolveX11VisualId()
  if (servers.get(serial) !== entry) {
    return { opened: false, reason: "the MJPEG stream was stopped or replaced" }
  }

  const viewer = spawn(findFfplay(), [
    "-window_title", VIEWER_TITLE,
    ...(position ? ["-left", String(position.left), "-top", String(position.top)] : []),
    "-loglevel", "error",
    "-f", "mpjpeg",        // MIME multipart-JPEG demuxer (multipart/x-mixed-replace)
    "-fflags", "nobuffer", // low latency: don't buffer input
    "-flags", "low_delay",
    "-framedrop",          // drop late frames to stay current on a live stream
    url,
  ], {
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      ...process.env,
      ...(visualId ? { SDL_VIDEO_X11_VISUALID: visualId } : {}),
    },
  })
  const stderr = outputTail([viewer.stderr])

  const spawned = await new Promise<Error | null>((resolve) => {
    viewer.once("spawn", () => resolve(null))
    viewer.once("error", (err) => resolve(err))
  })
  viewer.on("error", (err) => {
    console.error(`[viewer] ffplay error for ${serial}:`, err.message)
  })
  if (spawned) {
    return { opened: false, reason: `ffplay could not be started: ${spawned.message}` }
  }

  if (servers.get(serial) !== entry) {
    viewer.kill()
    return { opened: false, reason: "the MJPEG stream was stopped or replaced" }
  }
  entry.viewerProcess = viewer
  viewer.on("exit", () => {
    if (entry.viewerProcess === viewer) entry.viewerProcess = null
  })

  // Spawning is not opening a window: ffplay exits at once when SDL cannot
  // open a display or the stream cannot be read.
  const exit = await earlyExit(viewer, VIEWER_STARTUP_GRACE_MS)
  if (exit) {
    const output = stderr()
    return {
      opened: false,
      reason: `ffplay exited right after starting (${describeExit(exit)})` +
        (output ? `: ${output}` : ""),
    }
  }
  return { opened: true }
}

export function stopMjpegServer(serial: string): boolean {
  const entry = servers.get(serial)
  if (!entry) return false
  servers.delete(serial)
  clearInterval(entry.intervalId)
  for (const res of entry.clients.keys()) {
    try { res.end() } catch (err) {
      console.error(`[mjpeg] Failed to end client for ${serial}:`, err)
    }
  }
  entry.server.close()
  stopEntryViewer(entry)
  return true
}

/** Stops every MJPEG server and its viewer window, for the server's shutdown. */
export function stopAllMjpegServers(): void {
  for (const serial of Array.from(servers.keys())) {
    stopMjpegServer(serial)
  }
}

export function isMjpegServerRunning(serial: string): boolean {
  return servers.has(serial)
}

export function getMjpegPort(serial: string): number | null {
  return servers.get(serial)?.port ?? null
}
