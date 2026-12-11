import { describe, it, expect, vi, afterEach } from "vitest"
import http from "http"

const FRAME = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from("test frame"), Buffer.from([0xff, 0xd9])])

// The MJPEG server reads frames from the session; a fixed frame stands in.
vi.mock("../src/utils/scrcpy.js", () => ({
  getLatestFrame: () => FRAME,
  getSession: () => undefined,
  onFrameSizeChange: () => () => {},
}))

const { parseViewerWindows, startMjpegServer, stopMjpegServer } = await import("../src/utils/mjpeg.js")

describe("parseViewerWindows", () => {
  // A line of `xwininfo -root -tree` with ffplay launched at -left 300 -top 200
  // under XFCE: the picture sits 1,24 inside the window manager's frame.
  const XFCE_LINE = '        0x4000009 "scrcpy-mcp": ("ffplay" "ffplay")  464x1024+1+24  +301+224'

  it("returns the frame position ffplay was placed at", () => {
    expect(parseViewerWindows(XFCE_LINE)).toEqual([{ id: "0x4000009", left: 300, top: 200 }])
  })

  it("places a window without a window manager frame by its own position", () => {
    const line = '     0x1200003 "scrcpy-mcp": ("ffplay" "ffplay")  464x1024+640+80  +640+80'
    expect(parseViewerWindows(line)).toEqual([{ id: "0x1200003", left: 640, top: 80 }])
  })

  it("lists every viewer and ignores other windows", () => {
    const tree = [
      "xwininfo: Window id: 0x314 (the root window) (has no name)",
      '     0xbbd645 (has no name): ()  466x1049+300+200  +300+200',
      XFCE_LINE,
      '        0x2a00007 "scrcpy-mcp - Visual Studio Code": ("code" "Code")  2560x1415+0+0  +0+25',
      '        0x4400009 "scrcpy-mcp": ("ffplay" "ffplay")  1024x464+1+24  +1501+-176',
    ].join("\n")
    expect(parseViewerWindows(tree)).toEqual([
      { id: "0x4000009", left: 300, top: 200 },
      { id: "0x4400009", left: 1500, top: -200 },
    ])
  })

  it("returns nothing without a viewer", () => {
    expect(parseViewerWindows("xwininfo: Window id: 0x314 (the root window) (has no name)")).toEqual([])
  })
})

describe("MJPEG server", () => {
  const serial = "MJPEG-TEST"

  afterEach(() => {
    stopMjpegServer(serial)
  })

  function firstFrame(url: string): Promise<{ type: string | undefined; body: Buffer }> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        request.destroy()
        reject(new Error("no frame within 1 s"))
      }, 1000)
      const request = http.get(url, (res) => {
        let body = Buffer.alloc(0)
        res.on("data", (chunk: Buffer) => {
          body = Buffer.concat([body, chunk])
          if (body.includes(FRAME)) {
            clearTimeout(timer)
            request.destroy()
            resolve({ type: res.headers["content-type"], body })
          }
        })
      })
      request.on("error", (err) => {
        if ((err as NodeJS.ErrnoException).code !== "ECONNRESET") reject(err)
      })
    })
  }

  // The frame does not change here, as on a still screen: the server's timer
  // sends it once, to the clients connected then. A client that connects
  // later, like a viewer reopened after a rotation, used to get nothing.
  it("sends a client that connects later the current frame without waiting for a new one", async () => {
    const port = 47000 + Math.floor(Math.random() * 2000)
    const url = await startMjpegServer(serial, port)

    const first = await firstFrame(url)
    expect(first.type).toContain("multipart/x-mixed-replace")

    const later = await firstFrame(url)
    expect(later.type).toContain("multipart/x-mixed-replace")
    expect(later.body.toString("latin1")).toContain(`Content-Length: ${FRAME.length}`)
  })
})
