import { describe, it, expect, vi, afterEach } from "vitest"
import http from "http"
import net from "net"

const frameState = vi.hoisted(() => ({ current: null as Buffer | null }))

// The MJPEG server reads frames from the session.
vi.mock("../src/utils/scrcpy.js", () => ({
  getLatestFrame: () => frameState.current,
  getSession: () => undefined,
  onFrameSizeChange: () => () => {},
}))

const FRAME = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from("test frame"), Buffer.from([0xff, 0xd9])])
frameState.current = FRAME

const {
  isAllowedMjpegHost, parseViewerWindows, startMjpegServer, stopMjpegServer,
} = await import("../src/utils/mjpeg.js")

describe("isAllowedMjpegHost", () => {
  it("accepts loopback hostnames with or without a port", () => {
    for (const host of ["127.0.0.1", "127.0.0.1:8080", "localhost", "LOCALHOST:54321", "[::1]", "[::1]:9000"]) {
      expect(isAllowedMjpegHost(host)).toBe(true)
    }
  })

  it("rejects other hosts, malformed values, and a missing Host header", () => {
    for (const host of [
      undefined,
      "",
      "evil.example",
      "evil.example:8080",
      "127.0.0.1.evil.example",
      "localhost.evil.example:80",
      "127.0.0.1:",
      "127.0.0.1:http",
      "localhost:80:90",
      "::1",
      "[::1]:",
      "[::2]:80",
    ]) {
      expect(isAllowedMjpegHost(host)).toBe(false)
    }
  })
})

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
    frameState.current = FRAME
    vi.restoreAllMocks()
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

  function accepts(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = net.connect(port, "127.0.0.1")
      socket.once("connect", () => {
        socket.destroy()
        resolve(true)
      })
      socket.once("error", () => resolve(false))
    })
  }

  // Ports the OS hands out are free; holding both open until each is known
  // keeps the two different.
  async function freePorts(count: number): Promise<number[]> {
    const holders = await Promise.all(Array.from({ length: count }, () =>
      new Promise<net.Server>((resolve, reject) => {
        const holder = net.createServer()
        holder.once("error", reject)
        holder.listen(0, "127.0.0.1", () => resolve(holder))
      })))
    const ports = holders.map((holder) => (holder.address() as net.AddressInfo).port)
    await Promise.all(holders.map((holder) =>
      new Promise<void>((resolve) => holder.close(() => resolve()))))
    return ports
  }

  // Another process can take a port between freePorts() and the bind, so a
  // bind that finds it taken is retried with fresh ports.
  async function overlappingStarts(): Promise<[number, number]> {
    for (let attempt = 1; ; attempt++) {
      const [first, second] = await freePorts(2)
      const results = await Promise.allSettled([
        startMjpegServer(serial, first),
        startMjpegServer(serial, second),
      ])
      const errors = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason as NodeJS.ErrnoException] : [])
      if (errors.length === 0) return [first, second]
      stopMjpegServer(serial)
      const other = errors.find((error) => error.code !== "EADDRINUSE")
      if (other) throw other
      if (attempt === 5) throw errors[0]
    }
  }

  it("leaves only one server listening when two starts overlap", async () => {
    const [first, second] = await overlappingStarts()

    const listening = [await accepts(first), await accepts(second)]
    expect(listening.filter(Boolean)).toHaveLength(1)

    stopMjpegServer(serial)
    expect([await accepts(first), await accepts(second)]).toEqual([false, false])
  })

  function statusFor(url: string, host: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const request = http.request(url, { headers: { Host: host } }, (res) => {
        const status = res.statusCode ?? 0
        res.destroy()
        request.destroy()
        resolve(status)
      })
      request.on("error", (err) => {
        if ((err as NodeJS.ErrnoException).code !== "ECONNRESET") reject(err)
      })
      request.end()
    })
  }

  it("refuses requests whose Host header is not loopback", async () => {
    const port = 47000 + Math.floor(Math.random() * 2000)
    const url = await startMjpegServer(serial, port)

    expect(await statusFor(url, "evil.example")).toBe(403)
    expect(await statusFor(url, `evil.example:${port}`)).toBe(403)
    expect(await statusFor(url, "localhost")).toBe(200)
    expect(await statusFor(url, `127.0.0.1:${port}`)).toBe(200)
  })

  const LARGE_FRAME_BYTES = 1024 * 1024

  function largeFrame(value: number): Buffer {
    const frame = Buffer.alloc(LARGE_FRAME_BYTES, value)
    frame[0] = 0xff
    frame[1] = 0xd8
    frame[frame.length - 2] = 0xff
    frame[frame.length - 1] = 0xd9
    return frame
  }

  function captureServerResponses(): Set<http.ServerResponse> {
    const responses = new Set<http.ServerResponse>()
    const write = http.OutgoingMessage.prototype.write
    vi.spyOn(http.OutgoingMessage.prototype, "write").mockImplementation(
      function (this: http.ServerResponse, chunk: Buffer) {
        responses.add(this)
        return write.call(this, chunk)
      }
    )
    return responses
  }

  async function pausedClient(port: number): Promise<net.Socket> {
    const socket = net.connect(port, "127.0.0.1")
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", () => resolve())
      socket.once("error", reject)
    })
    socket.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`)
    socket.pause()
    return socket
  }

  async function activeClient(url: string) {
    const request = http.get(url)
    request.on("error", () => {})
    const response = await new Promise<http.IncomingMessage>((resolve) => {
      request.once("response", resolve)
    })
    let body = Buffer.alloc(0)
    response.on("data", (chunk: Buffer) => {
      body = Buffer.concat([body, chunk])
    })
    return { request, response, body: () => body }
  }

  async function responseFor(
    responses: Set<http.ServerResponse>,
    client: net.Socket
  ): Promise<http.ServerResponse> {
    let found: http.ServerResponse | undefined
    await vi.waitFor(() => {
      found = Array.from(responses).find((res) => res.socket?.remotePort === client.localPort)
      expect(found).toBeDefined()
    })
    return found!
  }

  function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }

  it("bounds a stalled client's buffered data while another client gets new frames", async () => {
    const responses = captureServerResponses()
    frameState.current = largeFrame(0)
    const [port] = await freePorts(1)
    const url = await startMjpegServer(serial, port)
    let stalled: net.Socket | undefined
    let active: Awaited<ReturnType<typeof activeClient>> | undefined
    try {
      stalled = await pausedClient(port)
      active = await activeClient(url)
      const stalledResponse = await responseFor(responses, stalled)

      const { body } = active
      for (let value = 1; value <= 10; value++) {
        const frame = largeFrame(value)
        frameState.current = frame
        // A client still taking one frame skips the next, so each has to arrive
        // before the screen changes again.
        await vi.waitFor(() => {
          expect(body().includes(frame)).toBe(true)
        }, { timeout: 2000 })
      }

      expect(stalledResponse.writableLength).toBeLessThanOrEqual(LARGE_FRAME_BYTES * 3)
    } finally {
      stalled?.destroy()
      active?.request.destroy()
      active?.response.destroy()
    }
  }, 25000)

  it("sends the latest frame when a stalled client reads again on a still screen", async () => {
    captureServerResponses()
    frameState.current = largeFrame(20)
    const [port] = await freePorts(1)
    await startMjpegServer(serial, port)
    let stalled: net.Socket | undefined
    try {
      stalled = await pausedClient(port)
      let latest = frameState.current!
      for (let value = 21; value <= 28; value++) {
        latest = largeFrame(value)
        frameState.current = latest
        await delay(60)
      }
      await delay(60)

      const received: Buffer[] = []
      stalled.on("data", (chunk: Buffer) => received.push(chunk))
      stalled.resume()
      await vi.waitFor(() => {
        expect(Buffer.concat(received).includes(latest)).toBe(true)
      }, { timeout: 2000 })
    } finally {
      stalled?.destroy()
    }
  })
})
