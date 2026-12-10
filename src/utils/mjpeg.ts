import http from "http"
import { spawn, execFile } from "child_process"
import { getLatestFrame, getSession } from "./scrcpy.js"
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
  clients: Set<http.ServerResponse>
  intervalId: NodeJS.Timeout
  port: number
}

const servers = new Map<string, MjpegEntry>()
const BOUNDARY = "scrcpy_frame"
const FRAME_INTERVAL_MS = 33 // ~30 fps

export async function startMjpegServer(serial: string, port: number): Promise<string> {
  if (servers.has(serial)) stopMjpegServer(serial)

  const clients = new Set<http.ServerResponse>()

  const server = http.createServer((_req, res) => {
    res.writeHead(200, {
      "Content-Type": `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
    })
    clients.add(res)
    res.on("close", () => clients.delete(res))
  })

  // Wait for listen to succeed; reject immediately on bind error
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", reject)
      resolve()
    })
  })

  let lastFrame: Buffer | null = null

  const intervalId = setInterval(() => {
    if (clients.size === 0) return
    const frame = getLatestFrame(serial)
    if (!frame || frame === lastFrame) return
    lastFrame = frame

    const header = Buffer.from(
      `--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`
    )
    const tail = Buffer.from("\r\n")
    const chunk = Buffer.concat([header, frame, tail])

    for (const res of clients) {
      try { res.write(chunk) } catch (err) {
        console.error(`[mjpeg] Failed to write to client for ${serial}:`, err)
        clients.delete(res)
      }
    }
  }, FRAME_INTERVAL_MS)

  // Runtime error handler (after successful bind)
  server.on("error", (err) => {
    console.error(`[mjpeg] Server error for ${serial}:`, err)
    clearInterval(intervalId)
    for (const res of clients) {
      try { res.end() } catch (e) {
        console.error(`[mjpeg] Failed to end client for ${serial}:`, e)
      }
    }
    server.close((closeErr) => {
      if (closeErr) console.error(`[mjpeg] Failed to close server for ${serial}:`, closeErr)
    })
    servers.delete(serial)
  })

  servers.set(serial, { server, clients, intervalId, port })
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

export async function startStreamViewer(serial: string, url: string): Promise<ViewerResult> {
  const session = getSession(serial)
  if (!session) return { opened: false, reason: "no scrcpy session for this device" }

  if (session.viewerProcess && !session.viewerProcess.killed) {
    session.viewerProcess.kill()
  }
  session.viewerProcess = null

  if (!hasViewerDisplay()) {
    return {
      opened: false,
      reason: "no display on this host (DISPLAY and WAYLAND_DISPLAY are unset)",
    }
  }

  // ffplay uses SDL, which can pick a broken default visual on virtual/VM X11
  // displays; reuse the resolved visual id if we have one.
  const visualId = await resolveX11VisualId()

  const viewer = spawn(findFfplay(), [
    "-window_title", "scrcpy-mcp",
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

  session.viewerProcess = viewer
  viewer.on("exit", () => {
    if (session.viewerProcess === viewer) {
      session.viewerProcess = null
    }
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
  clearInterval(entry.intervalId)
  for (const res of entry.clients) {
    try { res.end() } catch (err) {
      console.error(`[mjpeg] Failed to end client for ${serial}:`, err)
    }
  }
  entry.server.close()

  const session = getSession(serial)
  if (session) {
    if (session.viewerProcess && !session.viewerProcess.killed) {
      session.viewerProcess.kill()
    }
    session.viewerProcess = null
  }

  servers.delete(serial)
  return true
}

export function isMjpegServerRunning(serial: string): boolean {
  return servers.has(serial)
}

export function getMjpegPort(serial: string): number | null {
  return servers.get(serial)?.port ?? null
}
