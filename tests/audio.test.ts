import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { EventEmitter } from "events"
import * as net from "net"
import * as os from "os"
import * as fs from "fs"
import * as path from "path"
import {
  parseAudioHeader,
  buildServerArgs,
  receiveAudioHeader,
  receiveDeviceMeta,
  videoMetaLayout,
} from "../src/utils/scrcpy.js"
import {
  AUDIO_CODEC_ID_RAW,
  AUDIO_CODEC_ID_OPUS,
  AUDIO_CODEC_ID_AAC,
  AUDIO_CODEC_ID_FLAC,
  AUDIO_STREAM_DISABLED,
  AUDIO_STREAM_CONFIG_ERROR,
  AUDIO_SAMPLE_RATE,
} from "../src/utils/constants.js"
import {
  startAudioHub,
  attachAudioSink,
  detachAudioSink,
  listAudioSinks,
  claimAudioSink,
  releaseAudioSink,
  listAudioUsers,
  stopAudioHub,
  onAudioHubStopped,
  pcmDurationSeconds,
  createRecordingSink,
  createClipSink,
  discardAllClips,
  finishAllRecordings,
  createPlaybackSink,
  playbackArgs,
  playbackStartupFailure,
  channelArgsFromHelp,
  startPlayback,
  ffmpegHasLibopus,
  classifyFfmpegExit,
} from "../src/utils/audio.js"
import {
  finaliseRecording,
  getAvailableBytes,
  recordingSinks,
  PCM_BYTES_PER_SECOND,
  OPUS_BYTES_PER_SECOND,
  recordingBudgetBytes,
  requestPlaybackStop,
  takePlaybackStopRequest,
  finishPlaybackStart,
  type ActiveRecording,
} from "../src/tools/audio.js"
import type { PlaybackSink } from "../src/utils/audio.js"
import { probeBinary } from "../src/utils/ffmpeg.js"

describe("parseAudioHeader", () => {
  function headerBytes(id: number): Buffer {
    const buf = Buffer.alloc(4)
    buf.writeUInt32BE(id, 0)
    return buf
  }

  it("recognises raw codec", () => {
    expect(parseAudioHeader(headerBytes(AUDIO_CODEC_ID_RAW))).toEqual({
      kind: "codec",
      codec: "raw",
    })
  })

  it("recognises opus codec", () => {
    expect(parseAudioHeader(headerBytes(AUDIO_CODEC_ID_OPUS))).toEqual({
      kind: "codec",
      codec: "opus",
    })
  })

  it("recognises aac codec", () => {
    expect(parseAudioHeader(headerBytes(AUDIO_CODEC_ID_AAC))).toEqual({
      kind: "codec",
      codec: "aac",
    })
  })

  it("recognises flac codec", () => {
    expect(parseAudioHeader(headerBytes(AUDIO_CODEC_ID_FLAC))).toEqual({
      kind: "codec",
      codec: "flac",
    })
  })

  it("treats 0x00000000 as disabled", () => {
    expect(parseAudioHeader(headerBytes(AUDIO_STREAM_DISABLED))).toEqual({
      kind: "disabled",
    })
  })

  it("treats 0x00000001 as config error", () => {
    expect(parseAudioHeader(headerBytes(AUDIO_STREAM_CONFIG_ERROR))).toEqual({
      kind: "error",
    })
  })

  it("returns unknown for garbage input", () => {
    const result = parseAudioHeader(headerBytes(0xdeadbeef))
    expect(result).toEqual({ kind: "unknown", id: 0xdeadbeef })
  })

  it("returns unknown for a short buffer", () => {
    expect(parseAudioHeader(Buffer.from([0x00, 0x72]))).toEqual({
      kind: "unknown",
      id: -1,
    })
  })
})

describe("buildServerArgs audio args", () => {
  it.each(["3.3.4", "4.1"])(
    "omits audio options by default for version %s",
    (version) => {
      const args = buildServerArgs("SERIAL", 0x1234, version)
      expect(args).toContain("audio=false")
      expect(args).not.toContain("audio_codec=raw")
      expect(args).not.toContain("audio_source=output")
      expect(args).not.toContain("audio_dup=true")
    }
  )

  it.each(["3.3.4", "4.1"])(
    "adds raw audio args when audio=true for version %s",
    (version) => {
      const args = buildServerArgs("SERIAL", 0x1234, version, { audio: true })
      expect(args).toContain("audio=true")
      expect(args).toContain("audio_codec=raw")
      expect(args).toContain("audio_source=output")
      expect(args).not.toContain("audio_dup=true")
    }
  )

  it.each(["3.3.4", "4.1"])(
    "honours audioSource and audioDup for version %s",
    (version) => {
      const args = buildServerArgs("SERIAL", 0x1234, version, {
        audio: true,
        audioSource: "playback",
        audioDup: true,
      })
      expect(args).toContain("audio_source=playback")
      expect(args).toContain("audio_dup=true")
    }
  )
})

describe("AudioHub", () => {
  let socket: net.Socket

  beforeEach(() => {
    socket = new EventEmitter() as unknown as net.Socket
    socket.resume = vi.fn()
    socket.off = socket.off.bind(socket)
    socket.on = socket.on.bind(socket)
  })

  afterEach(() => {
    stopAudioHub("test-device")
  })

  it("fans chunks out to every attached sink", () => {
    const receivedA: Buffer[] = []
    const receivedB: Buffer[] = []
    startAudioHub("test-device", socket)
    attachAudioSink("test-device", {
      id: "a",
      write: (chunk) => receivedA.push(chunk),
      end: () => {},
    })
    attachAudioSink("test-device", {
      id: "b",
      write: (chunk) => receivedB.push(chunk),
      end: () => {},
    })

    const chunk = Buffer.from("pcm-data")
    socket.emit("data", chunk)

    expect(receivedA).toEqual([chunk])
    expect(receivedB).toEqual([chunk])
  })

  it("gives the sinks the PCM of a framed stream, header bytes left out", () => {
    const received: Buffer[] = []
    const packet = (pcm: string) => {
      const header = Buffer.alloc(12)
      header.writeUInt32BE(pcm.length, 8)
      return Buffer.concat([header, Buffer.from(pcm)])
    }
    const stream = Buffer.concat([packet("first"), packet("second")])
    // The first bytes arrive before any sink, as the header overflow does.
    startAudioHub("test-device", socket, stream.subarray(0, 5), "v4")
    attachAudioSink("test-device", {
      id: "sink",
      write: (chunk) => received.push(chunk),
      end: () => {},
    })
    socket.emit("data", stream.subarray(5, 20))
    socket.emit("data", stream.subarray(20))

    expect(Buffer.concat(received).toString()).toBe("firstsecond")
  })

  it("drops the audio of a framed packet that arrives while no sink listens", () => {
    const received: Buffer[] = []
    const header = Buffer.alloc(12)
    header.writeUInt32BE(8, 8)
    startAudioHub("test-device", socket, undefined, "v4")
    attachAudioSink("test-device", { id: "first", write: () => {}, end: () => {} })
    detachAudioSink("test-device", "first")
    socket.emit("data", Buffer.concat([header, Buffer.from("idle")]))
    attachAudioSink("test-device", {
      id: "second",
      write: (chunk) => received.push(chunk),
      end: () => {},
    })
    socket.emit("data", Buffer.from("live"))

    expect(Buffer.concat(received).toString()).toBe("live")
  })

  it("has passed on the audio already received when the socket closes mid-packet", () => {
    const received: Buffer[] = []
    let ended = false
    const header = Buffer.alloc(12)
    header.writeUInt32BE(1920, 8)
    startAudioHub("test-device", socket, undefined, "v3")
    attachAudioSink("test-device", {
      id: "recording",
      write: (chunk) => received.push(chunk),
      end: () => { ended = true },
    })
    socket.emit("data", Buffer.concat([header, Buffer.alloc(960, 7)]))
    socket.emit("close")

    expect(ended).toBe(true)
    expect(Buffer.concat(received)).toEqual(Buffer.alloc(960, 7))
  })

  it("detaches a sink and stops delivering to it", () => {
    const received: Buffer[] = []
    startAudioHub("test-device", socket)
    attachAudioSink("test-device", {
      id: "target",
      write: (chunk) => received.push(chunk),
      end: () => {},
    })
    detachAudioSink("test-device", "target")

    socket.emit("data", Buffer.from("lost"))
    expect(received).toEqual([])
    expect(listAudioSinks("test-device")).toEqual([])
  })

  it("discards chunks when no sinks are attached", () => {
    startAudioHub("test-device", socket)
    expect(() => socket.emit("data", Buffer.from("orphan"))).not.toThrow()
    expect(listAudioSinks("test-device")).toEqual([])
  })

  it("resumes the socket as soon as the hub starts", () => {
    startAudioHub("test-device", socket)
    expect(socket.resume).toHaveBeenCalledTimes(1)

    attachAudioSink("test-device", {
      id: "a",
      write: () => {},
      end: () => {},
    })
    attachAudioSink("test-device", {
      id: "b",
      write: () => {},
      end: () => {},
    })
    expect(socket.resume).toHaveBeenCalledTimes(1)
  })

  it("drops the header overflow and audio that arrive with no sink", () => {
    const received: Buffer[] = []
    startAudioHub("test-device", socket, Buffer.from("old-overflow"))
    socket.emit("data", Buffer.alloc(4))

    attachAudioSink("test-device", {
      id: "sink",
      write: (chunk) => received.push(chunk),
      end: () => {},
    })
    socket.emit("data", Buffer.from("live"))

    expect(Buffer.concat(received).toString()).toBe("live")
  })

  it("keeps packet framing when the overflow ends inside a packet header", () => {
    const received: Buffer[] = []
    const packet = (pcm: string) => {
      const header = Buffer.alloc(12)
      header.writeUInt32BE(pcm.length, 8)
      return Buffer.concat([header, Buffer.from(pcm)])
    }
    const idle = packet("idle")
    startAudioHub("test-device", socket, idle.subarray(0, 5), "v4")
    socket.emit("data", idle.subarray(5))

    attachAudioSink("test-device", {
      id: "sink",
      write: (chunk) => received.push(chunk),
      end: () => {},
    })
    const live = packet("live")
    socket.emit("data", live.subarray(0, 7))
    socket.emit("data", live.subarray(7))

    expect(Buffer.concat(received).toString()).toBe("live")
  })

  it.each([1, 2, 3, 4])(
    "starts a sink at the next whole sample after %i PCM bytes",
    (bytesBeforeJoin) => {
      const received: Buffer[] = []
      const prefix = Buffer.from([0xf0, 0xf1, 0xf2, 0xf3]).subarray(0, bytesBeforeJoin)
      const next = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7])
      startAudioHub("test-device", socket)
      socket.emit("data", prefix)

      attachAudioSink("test-device", {
        id: "sink",
        write: (chunk) => received.push(chunk),
        end: () => {},
      })
      socket.emit("data", next)

      const skip = (4 - (bytesBeforeJoin % 4)) % 4
      expect(Buffer.concat(received)).toEqual(next.subarray(skip))
    }
  )

  it("aligns a sink when the bytes to skip span two chunks", () => {
    const received: Buffer[] = []
    startAudioHub("test-device", socket)
    socket.emit("data", Buffer.from([0xaa]))
    attachAudioSink("test-device", {
      id: "sink",
      write: (chunk) => received.push(chunk),
      end: () => {},
    })

    socket.emit("data", Buffer.from([0xbb, 0xcc]))
    socket.emit("data", Buffer.from([0xdd, 1, 2, 3, 4]))

    expect(Buffer.concat(received)).toEqual(Buffer.from([1, 2, 3, 4]))
  })

  it("loses nothing in an attached sink when another sink joins", () => {
    const existing: Buffer[] = []
    const joining: Buffer[] = []
    const beforeJoin = Buffer.from([0x10])
    const afterJoin = Buffer.from([0x11, 0x12, 0x13, 0x14, 0x15])
    startAudioHub("test-device", socket)
    attachAudioSink("test-device", {
      id: "existing",
      write: (chunk) => existing.push(chunk),
      end: () => {},
    })
    socket.emit("data", beforeJoin)

    attachAudioSink("test-device", {
      id: "joining",
      write: (chunk) => joining.push(chunk),
      end: () => {},
    })
    socket.emit("data", afterJoin)

    expect(existing).toEqual([beforeJoin, afterJoin])
    expect(Buffer.concat(joining)).toEqual(afterJoin.subarray(3))
  })

  it("notifies hub-stop listeners when the hub stops", () => {
    const listener = vi.fn()
    onAudioHubStopped(listener)
    startAudioHub("test-device", socket)

    stopAudioHub("test-device")
    expect(listener).toHaveBeenCalledWith("test-device")
  })

  it("detaches a throwing sink without disturbing others", () => {
    const received: Buffer[] = []
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    startAudioHub("test-device", socket)
    attachAudioSink("test-device", {
      id: "bad",
      write: () => {
        throw new Error("boom")
      },
      end: () => {},
    })
    attachAudioSink("test-device", {
      id: "good",
      write: (chunk) => received.push(chunk),
      end: () => {},
    })

    const chunk = Buffer.from("pcm-data")
    socket.emit("data", chunk)

    expect(received).toEqual([chunk])
    expect(listAudioSinks("test-device")).toEqual(["good"])
    consoleSpy.mockRestore()
  })

})

describe("pcmDurationSeconds", () => {
  it("computes duration from raw PCM byte count", () => {
    // 48000 Hz, 2 channels, 2 bytes/sample -> 192000 bytes/sec
    expect(pcmDurationSeconds(192000)).toBe(1)
    expect(pcmDurationSeconds(96000)).toBe(0.5)
  })
})

describe("header reads leave the socket paused", () => {
  // Regression: receiveDeviceMeta/receiveAudioHeader used to resume the socket
  // and never pause it again. A flowing socket with no "data" listener discards
  // what arrives next, so with audio enabled the h264 config packet was lost
  // between the metadata read and startVideoStream — ffmpeg then never decoded
  // a frame and screenshots silently fell back to `adb screencap`.
  async function socketPair(): Promise<{
    client: net.Socket
    server: net.Socket
    close: () => void
  }> {
    const srv = net.createServer()
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve))
    const port = (srv.address() as net.AddressInfo).port
    const [client, server] = await Promise.all([
      new Promise<net.Socket>((resolve) => {
        const s = net.createConnection({ port, host: "127.0.0.1" }, () => resolve(s))
      }),
      new Promise<net.Socket>((resolve) => srv.once("connection", resolve)),
    ])
    return {
      client,
      server,
      close: () => {
        client.destroy()
        server.destroy()
        srv.close()
      },
    }
  }

  it("pauses the audio socket and keeps later bytes for the hub", async () => {
    const { client, server, close } = await socketPair()
    try {
      const header = Buffer.alloc(4)
      header.writeUInt32BE(AUDIO_CODEC_ID_RAW, 0)
      server.write(header)

      const result = await receiveAudioHeader(client, 0)
      expect(result.header).toEqual({ kind: "codec", codec: "raw" })
      expect(client.isPaused()).toBe(true)

      // Bytes sent while nothing is attached must survive until a consumer
      // resumes the socket, not be dropped on the floor.
      server.write(Buffer.from("pcm-payload"))
      await new Promise((resolve) => setTimeout(resolve, 50))

      const received = await new Promise<Buffer>((resolve) => {
        client.once("data", resolve)
        client.resume()
      })
      expect(received.toString()).toBe("pcm-payload")
    } finally {
      close()
    }
  })

  it("pauses the video socket and keeps the stream bytes that follow", async () => {
    const { client, server, close } = await socketPair()
    try {
      const layout = videoMetaLayout("3.3.4")
      const meta = Buffer.alloc(layout.metaSize)
      meta.write("test-device", 0, "utf8")
      meta.writeUInt32BE(480, layout.widthOffset)
      meta.writeUInt32BE(1024, layout.heightOffset)
      server.write(meta)

      const result = await receiveDeviceMeta(client, 0, layout)
      expect(result.width).toBe(480)
      expect(result.height).toBe(1024)
      expect(client.isPaused()).toBe(true)

      server.write(Buffer.from("h264-config"))
      await new Promise((resolve) => setTimeout(resolve, 50))

      const received = await new Promise<Buffer>((resolve) => {
        client.once("data", resolve)
        client.resume()
      })
      expect(received.toString()).toBe("h264-config")
    } finally {
      close()
    }
  })
})

describe("classifyFfmpegExit", () => {
  it("treats a clean exit as no failure", () => {
    expect(classifyFfmpegExit(0, null, false)).toBeNull()
  })

  it("reports a nonzero exit code", () => {
    expect(classifyFfmpegExit(1, null, false)).toMatch(/exited with code 1/)
  })

  // end() force-kills ffmpeg when it overruns the finalisation timeout; the
  // container is still written best-effort, and `killed` already reports it.
  it("accepts the SIGKILL that end() sends", () => {
    expect(classifyFfmpegExit(null, "SIGKILL", true)).toBeNull()
  })

  // Regression: the handler used to ignore every code === null exit, so an OOM
  // kill or a crash left failure unset and audio_record_stop reported a
  // truncated file as a good recording.
  it("reports a SIGKILL we did not send", () => {
    expect(classifyFfmpegExit(null, "SIGKILL", false)).toMatch(/terminated by SIGKILL/)
  })

  it("reports a crash signal even after a force-kill was requested", () => {
    expect(classifyFfmpegExit(null, "SIGSEGV", true)).toMatch(/terminated by SIGSEGV/)
  })

  it("reports an external SIGTERM", () => {
    expect(classifyFfmpegExit(null, "SIGTERM", false)).toMatch(/terminated by SIGTERM/)
  })
})

describe("createRecordingSink failure reporting", () => {
  const hasFfmpeg = probeBinary("ffmpeg") !== null

  // ffmpeg spawns fine and only fails later, so audio_record_start cannot see
  // the error; the sink has to keep it so audio_record_stop can report it.
  it("retains a nonzero ffmpeg exit", async () => {
    if (!hasFfmpeg) return

    const sink = createRecordingSink(
      "test-serial",
      "/nonexistent-scrcpy-mcp-dir/out.wav"
    )
    await sink.ready
    sink.write(Buffer.alloc(4096))
    sink.end()
    await sink.closed

    expect(sink.failure).toMatch(/ffmpeg/)
  })

  it("reports no failure for a clean run", async () => {
    if (!hasFfmpeg) return

    const outputPath = path.join(os.tmpdir(), `scrcpy-mcp-test-${Date.now()}.wav`)
    const sink = createRecordingSink("test-serial", outputPath)
    await sink.ready
    sink.write(Buffer.alloc(Math.round(AUDIO_SAMPLE_RATE * 2 * 2 * 0.1)))
    sink.end()
    await sink.closed

    expect(sink.failure).toBeNull()
    fs.rmSync(outputPath, { force: true })
  })

  it("finishAllRecordings() ends a recording in progress, waits for it and keeps the file", async () => {
    if (!hasFfmpeg) return

    const outputPath = path.join(os.tmpdir(), `scrcpy-mcp-test-finish-${Date.now()}.wav`)
    const sink = createRecordingSink("test-serial", outputPath)
    await sink.ready
    sink.write(Buffer.alloc(Math.round(AUDIO_SAMPLE_RATE * 2 * 2 * 0.1)))
    let closed = false
    void sink.closed.then(() => { closed = true })

    await finishAllRecordings()

    expect(closed).toBe(true)
    expect(sink.failure).toBeNull()
    expect(fs.statSync(outputPath).size).toBeGreaterThan(44)
    fs.rmSync(outputPath, { force: true })
  })
})

describe("recording output format", () => {
  const hasFfmpeg = probeBinary("ffmpeg") !== null
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "scrcpy-mcp-recording-format-"))
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  async function record(outputPath: string, format: "wav" | "opus") {
    const sink = createRecordingSink("test-serial", outputPath, format)
    await sink.ready
    sink.write(Buffer.alloc(Math.round(AUDIO_SAMPLE_RATE * 2 * 2 * 0.1)))
    sink.end()
    await sink.closed
    expect(sink.failure).toBeNull()
    return sink
  }

  function magic(outputPath: string): string {
    return fs.readFileSync(outputPath).subarray(0, 4).toString("ascii")
  }

  it("writes WAV to a path with no extension", async () => {
    if (!hasFfmpeg) return
    const outputPath = path.join(tmpDir, "recording")
    await record(outputPath, "wav")
    expect(magic(outputPath)).toBe("RIFF")
  })

  it("writes Ogg Opus to a path ending in .wav", async () => {
    if (!hasFfmpeg || !ffmpegHasLibopus()) return
    const outputPath = path.join(tmpDir, "recording.wav")
    await record(outputPath, "opus")
    expect(magic(outputPath)).toBe("OggS")
  })

  it("writes WAV to a path ending in .opus", async () => {
    if (!hasFfmpeg) return
    const outputPath = path.join(tmpDir, "recording.opus")
    await record(outputPath, "wav")
    expect(magic(outputPath)).toBe("RIFF")
  })

  it.skipIf(process.platform === "win32")("writes a name with a colon", async () => {
    if (!hasFfmpeg) return
    const outputPath = path.join(tmpDir, "take:1.wav")
    await record(outputPath, "wav")
    expect(magic(outputPath)).toBe("RIFF")
  })
})

describe("createClipSink", () => {
  const hasFfmpeg = probeBinary("ffmpeg") !== null

  it("places the temp file under os.tmpdir()", async () => {
    if (!hasFfmpeg) return

    const sink = createClipSink("test-serial", "wav")
    expect(path.dirname(sink.outputPath)).toBe(os.tmpdir())
    expect(sink.mimeType).toBe("audio/wav")
    // No data was written; just end so the process exits and we can clean up.
    sink.end()
    await sink.closed
    await sink.collect().catch(() => {})
  })

  it("defaults to opus/ogg when libopus is available", async () => {
    if (!hasFfmpeg) return
    if (!ffmpegHasLibopus()) return

    const sink = createClipSink("test-serial")
    expect(sink.mimeType).toBe("audio/ogg")
    expect(sink.format).toBe("ogg")
    sink.end()
    await sink.closed
    await sink.collect().catch(() => {})
  })

  it("falls back to wav and reports the matching mimeType", async () => {
    if (!hasFfmpeg) return

    const sink = createClipSink("test-serial", "wav")
    expect(sink.mimeType).toBe("audio/wav")
    expect(sink.format).toBe("wav")
    sink.end()
    await sink.closed
    await sink.collect().catch(() => {})
  })

  it("collect() reads and deletes the temp file on success", async () => {
    if (!hasFfmpeg) return

    const sink = createClipSink("test-serial", "wav")
    await sink.ready
    sink.write(Buffer.alloc(Math.round(AUDIO_SAMPLE_RATE * 2 * 2 * 0.1)))
    sink.end()

    const buf = await sink.collect()
    expect(buf.length).toBeGreaterThan(0)
    expect(fs.existsSync(sink.outputPath)).toBe(false)
  })

  it("collect() deletes the temp file when reading fails", async () => {
    if (!hasFfmpeg) return

    const sink = createClipSink("test-serial", "wav")
    await sink.ready
    sink.write(Buffer.alloc(Math.round(AUDIO_SAMPLE_RATE * 2 * 2 * 0.05)))
    sink.end()
    await sink.closed

    // Simulate a failure after finalisation by removing the file before collect.
    fs.rmSync(sink.outputPath, { force: true })

    await expect(sink.collect()).rejects.toThrow()
    expect(fs.existsSync(sink.outputPath)).toBe(false)
  })

  it("keeps the partial file readable after device loss (end) and deletes on collect", async () => {
    if (!hasFfmpeg) return

    const sink = createClipSink("test-serial", "wav")
    await sink.ready
    sink.write(Buffer.alloc(Math.round(AUDIO_SAMPLE_RATE * 2 * 2 * 0.1)))
    // Hub stop calls end() on every sink; simulate that here.
    sink.end()
    await sink.closed

    expect(fs.existsSync(sink.outputPath)).toBe(true)
    const buf = await sink.collect()
    expect(buf.length).toBeGreaterThan(0)
    expect(fs.existsSync(sink.outputPath)).toBe(false)
  })

  // Skipped, not passed, without ffmpeg; in CI it has to be there.
  describe.skipIf(!hasFfmpeg && !process.env.CI)("temp file name", () => {
    let tmpDir: string

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "scrcpy-mcp-clip-name-"))
      for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, tmpDir)
    })

    afterEach(() => {
      vi.unstubAllEnvs()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    })

    // The folder is listed, rather than the clip read: on NTFS a name with a
    // colon writes to a hidden stream of another file, and reading it back works.
    it.each([
      ["Wi-Fi", "192.168.1.5:5555", "192.168.1.5_5555"],
      ["IPv6", "[fe80::1]:5555", "_fe80__1__5555"],
    ])("is a plain file for the serial of a %s device", async (_kind, serial, inName) => {
      const sink = createClipSink(serial, "wav")
      await sink.ready
      sink.write(Buffer.alloc(Math.round(AUDIO_SAMPLE_RATE * 2 * 2 * 0.1)))
      sink.end()
      await sink.closed

      const files = fs.readdirSync(tmpDir)
      const said = `ffmpeg: ${sink.failure ?? "no failure"}; files: ${JSON.stringify(files)}`
      expect(files, said).toHaveLength(1)
      expect(files[0].replace(/-\d{4}-\d\d-\d\dT[\d-]+Z/, ""), said)
        .toBe(`scrcpy-mcp-audio-clip-${inName}.wav`)
      expect(fs.statSync(path.join(tmpDir, files[0])).size).toBeGreaterThan(0)

      expect((await sink.collect()).length).toBeGreaterThan(0)
      expect(fs.readdirSync(tmpDir)).toEqual([])
    })
  })

  it("discardAllClips() ends a capture in progress and deletes its temp file", async () => {
    if (!hasFfmpeg) return

    const sink = createClipSink("test-serial", "wav")
    await sink.ready
    sink.write(Buffer.alloc(Math.round(AUDIO_SAMPLE_RATE * 2 * 2 * 0.1)))

    await discardAllClips()

    expect(fs.existsSync(sink.outputPath)).toBe(false)
  })

  it("discardAllClips() leaves out a clip that was already collected", async () => {
    if (!hasFfmpeg) return

    const sink = createClipSink("test-serial", "wav")
    await sink.ready
    sink.end()
    await sink.collect().catch(() => {})
    const discard = vi.spyOn(sink, "discard")

    await discardAllClips()

    expect(discard).not.toHaveBeenCalled()
  })
})

describe("finaliseRecording", () => {
  let socket: net.Socket

  beforeEach(() => {
    recordingSinks.clear()
    socket = new EventEmitter() as unknown as net.Socket
    socket.resume = vi.fn()
    socket.off = socket.off.bind(socket)
    socket.on = socket.on.bind(socket)
  })

  afterEach(() => {
    stopAudioHub("race-device")
    stopAudioHub("hub-stop-device")
    recordingSinks.clear()
  })

  function fakeRecordingSink(): RecordingSink {
    return {
      id: "recording",
      outputPath: "/tmp/fake.wav",
      format: "wav",
      closed: Promise.resolve(),
      get killed() { return false },
      get pcmBytes() { return 0 },
      get failure() { return null },
      ready: Promise.resolve(),
      write: () => {},
      end: vi.fn(),
    } as unknown as RecordingSink
  }

  it("finalises exactly once when user stop races the maxDuration timer", () => {
    vi.useFakeTimers()
    try {
      const sink = fakeRecordingSink()
      startAudioHub("race-device", socket)
      attachAudioSink("race-device", sink)
      const rec: ActiveRecording = {
        sink,
        timer: setTimeout(() => finaliseRecording("race-device", "maxDuration"), 100),
        stoppedReason: "user",
        finalised: false,
      }
      recordingSinks.set("race-device", rec)

      finaliseRecording("race-device", "user")
      vi.advanceTimersByTime(200)

      expect(sink.end).toHaveBeenCalledTimes(1)
      expect(rec.stoppedReason).toBe("user")
      expect(rec.finalised).toBe(true)
      expect(rec.timer).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it("sets deviceLost when the hub stops", () => {
    const sink = fakeRecordingSink()
    startAudioHub("hub-stop-device", socket)
    attachAudioSink("hub-stop-device", sink)
    const rec: ActiveRecording = {
      sink,
      timer: null,
      stoppedReason: "user",
      finalised: false,
    }
    recordingSinks.set("hub-stop-device", rec)

    finaliseRecording("hub-stop-device", "deviceLost")

    expect(rec.stoppedReason).toBe("deviceLost")
    expect(rec.finalised).toBe(true)
    expect(sink.end).toHaveBeenCalledOnce()
  })

  it("ignores a stale timer from an earlier recording on the same device", () => {
    const oldSink = fakeRecordingSink()
    const oldRec: ActiveRecording = {
      sink: oldSink,
      timer: null,
      stoppedReason: "user",
      finalised: true,
    }
    const newSink = fakeRecordingSink()
    startAudioHub("race-device", socket)
    attachAudioSink("race-device", newSink)
    const newRec: ActiveRecording = {
      sink: newSink,
      timer: null,
      stoppedReason: "user",
      finalised: false,
    }
    recordingSinks.set("race-device", newRec)

    expect(finaliseRecording("race-device", "maxDuration", oldRec)).toBe(false)
    expect(newRec.finalised).toBe(false)
    expect(newSink.end).not.toHaveBeenCalled()
  })
})

describe("claimAudioSink", () => {
  let socket: net.Socket

  beforeEach(() => {
    socket = new EventEmitter() as unknown as net.Socket
    socket.resume = vi.fn()
    socket.off = socket.off.bind(socket)
    socket.on = socket.on.bind(socket)
  })

  afterEach(() => {
    releaseAudioSink("claim-device", "clip")
    releaseAudioSink("claim-device", "recording")
    stopAudioHub("claim-device")
  })

  it("refuses a second claim of the same kind until released", () => {
    expect(claimAudioSink("claim-device", "clip")).toBe(true)
    expect(claimAudioSink("claim-device", "clip")).toBe(false)
    expect(claimAudioSink("claim-device", "recording")).toBe(true)
    releaseAudioSink("claim-device", "clip")
    expect(claimAudioSink("claim-device", "clip")).toBe(true)
  })

  it("refuses a claim while a sink of that kind is attached", () => {
    startAudioHub("claim-device", socket)
    attachAudioSink("claim-device", { id: "clip", write: () => {}, end: () => {} })
    expect(claimAudioSink("claim-device", "clip")).toBe(false)
  })

  it("lists attached sinks and claims, leaving out the caller's own use", () => {
    startAudioHub("claim-device", socket)
    attachAudioSink("claim-device", { id: "recording", write: () => {}, end: () => {} })
    expect(claimAudioSink("claim-device", "clip")).toBe(true)

    expect(listAudioUsers("claim-device")).toEqual(["recording", "clip"])
    expect(listAudioUsers("claim-device", "clip")).toEqual(["recording"])
  })
})

describe("getAvailableBytes", () => {
  it("returns bavail × bsize from statfs", async () => {
    vi.spyOn(fs.promises, "statfs").mockResolvedValue({
      bavail: 100,
      bsize: 4096,
    } as fs.StatsFs)

    const bytes = await getAvailableBytes("/some/dir")
    expect(bytes).toBe(409600)
  })

  it("returns a large number when statfs fails", async () => {
    vi.spyOn(fs.promises, "statfs").mockRejectedValue(new Error("ENOENT"))

    const bytes = await getAvailableBytes("/nonexistent")
    expect(bytes).toBe(Number.MAX_SAFE_INTEGER)
  })
})

describe("recording size budget", () => {
  it("budgets maxDuration × 192000 bytes", () => {
    expect(PCM_BYTES_PER_SECOND).toBe(192000)
    expect(300 * PCM_BYTES_PER_SECOND).toBe(57600000)
  })

  it("budgets opus at its 96 kbps bitrate rather than raw PCM", () => {
    expect(OPUS_BYTES_PER_SECOND).toBe(12000)
    expect(recordingBudgetBytes(3600, "opus")).toBe(43200000)
    expect(recordingBudgetBytes(3600, "wav")).toBe(691200000)
  })
})

describe("onAudioHubStopped cleans up every sink type", () => {
  let socket: net.Socket

  beforeEach(() => {
    socket = new EventEmitter() as unknown as net.Socket
    socket.resume = vi.fn()
    socket.off = socket.off.bind(socket)
    socket.on = socket.on.bind(socket)
  })

  afterEach(() => {
    stopAudioHub("sink-cleanup-device")
    recordingSinks.clear()
  })

  it("finalises a recording sink with deviceLost", () => {
    const ended: string[] = []
    const sink = {
      id: "recording",
      write: () => {},
      end: () => { ended.push("recording") },
    }
    const rec: ActiveRecording = {
      sink: sink as unknown as RecordingSink,
      timer: null,
      stoppedReason: "user",
      finalised: false,
    }
    recordingSinks.set("sink-cleanup-device", rec)

    startAudioHub("sink-cleanup-device", socket)
    attachAudioSink("sink-cleanup-device", sink)
    stopAudioHub("sink-cleanup-device")

    expect(ended).toContain("recording")
    expect(rec.stoppedReason).toBe("deviceLost")
    expect(rec.finalised).toBe(true)
  })

  it("ends playback and clip sinks via the hub", () => {
    const ended: string[] = []
    const playback = { id: "playback", write: () => {}, end: () => { ended.push("playback") } }
    const clip = { id: "clip", write: () => {}, end: () => { ended.push("clip") } }

    startAudioHub("sink-cleanup-device", socket)
    attachAudioSink("sink-cleanup-device", playback)
    attachAudioSink("sink-cleanup-device", clip)
    stopAudioHub("sink-cleanup-device")

    expect(ended).toContain("playback")
    expect(ended).toContain("clip")
  })
})

describe("playback sink", () => {
  const originalFfplay = process.env.FFPLAY_PATH
  const originalSdlDriver = process.env.SDL_AUDIODRIVER
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "scrcpy-mcp-ffplay-"))
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
    if (originalFfplay === undefined) delete process.env.FFPLAY_PATH
    else process.env.FFPLAY_PATH = originalFfplay
    if (originalSdlDriver === undefined) delete process.env.SDL_AUDIODRIVER
    else process.env.SDL_AUDIODRIVER = originalSdlDriver
  })

  function fakeFfplay(script: string): void {
    const file = path.join(tmpDir, "ffplay")
    fs.writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 })
    process.env.FFPLAY_PATH = file
  }

  // What `ffplay -hide_banner -h demuxer=s16le` prints for the pcm demuxer.
  const helpFfmpeg8 =
    "pcm demuxer AVOptions:\n" +
    "  -sample_rate       <int>        .D.........  (from 0 to INT_MAX) (default 44100)\n" +
    "  -ch_layout         <channel_layout> .D.........  (default \"mono\")\n"
  const helpFfmpeg44 =
    "pcm demuxer AVOptions:\n" +
    "  -sample_rate       <int>        .D.........  (from 0 to INT_MAX) (default 44100)\n" +
    "  -channels          <int>        .D.........  (from 0 to INT_MAX) (default 1)\n"
  const helpFfmpeg6 = helpFfmpeg44 +
    "  -ch_layout         <channel_layout> .D.........  (default \"mono\")\n"

  it("passes the channels as a layout to ffplay 5.1 and later", () => {
    // ffplay 7+ rejects `-ac 2` ("Option not found") and exits at once.
    expect(channelArgsFromHelp(helpFfmpeg8)).toEqual(["-ch_layout", "stereo"])
    expect(channelArgsFromHelp(helpFfmpeg6)).toEqual(["-ch_layout", "stereo"])
  })

  it("keeps -ac for ffplay older than 5.1, which has no ch_layout", () => {
    expect(channelArgsFromHelp(helpFfmpeg44)).toEqual(["-ac", "2"])
  })

  it("uses the layout when ffplay's help cannot be read", () => {
    expect(channelArgsFromHelp("")).toEqual(["-ch_layout", "stereo"])
  })

  it("asks the installed ffplay which channel option it takes", () => {
    if (!probeBinary("ffplay")) return
    const args = playbackArgs()
    const accepted = args.includes("-ch_layout") || args.includes("-ac")
    expect(accepted).toBe(true)
  })

  it("is accepted by the installed ffplay", async () => {
    if (!probeBinary("ffplay")) return
    // The dummy driver plays nothing, so this runs silently and without a
    // sound card; argument errors still make ffplay exit at once.
    process.env.SDL_AUDIODRIVER = "dummy"

    const sink = createPlaybackSink("test-serial")
    await sink.ready
    expect(await playbackStartupFailure(sink, 500)).toBeNull()
    sink.end()
    await sink.exited
  })

  it.skipIf(process.platform === "win32")(
    "reports an ffplay that exits right after starting, with what it said",
    async () => {
      fakeFfplay(
        "echo \"Failed to set value '2' for option 'ac': Option not found\" >&2\nexit 1"
      )
      const sink = createPlaybackSink("test-serial")
      await sink.ready

      const failure = await playbackStartupFailure(sink, 2000)
      expect(failure).toContain("exited right after starting (exit code 1)")
      expect(failure).toContain("Option not found")
    }
  )

  it.skipIf(process.platform === "win32")(
    "treats a clean exit before any input ended as a failure too",
    async () => {
      fakeFfplay("exit 0")
      const sink = createPlaybackSink("test-serial")
      await sink.ready
      expect(await playbackStartupFailure(sink, 2000)).toContain("exit code 0")
    }
  )

  it.skipIf(process.platform === "win32")(
    "reports nothing while ffplay keeps running",
    async () => {
      fakeFfplay("exec sleep 5")
      const sink = createPlaybackSink("test-serial")
      await sink.ready
      expect(await playbackStartupFailure(sink, 200)).toBeNull()
      sink.end()
      await sink.exited
      expect(sink.exit).not.toBeNull()
    }
  )
})

describe("startPlayback", () => {
  const serial = "test-playback"
  const originalFfplay = process.env.FFPLAY_PATH
  let socket: net.Socket
  let tmpDir: string
  let feeder: NodeJS.Timeout | null = null

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "scrcpy-mcp-ffplay-"))
    socket = new EventEmitter() as unknown as net.Socket
    socket.resume = vi.fn()
    socket.off = socket.off.bind(socket)
    socket.on = socket.on.bind(socket)
    startAudioHub(serial, socket)
  })

  afterEach(() => {
    if (feeder) clearInterval(feeder)
    feeder = null
    stopAudioHub(serial)
    fs.rmSync(tmpDir, { recursive: true, force: true })
    if (originalFfplay === undefined) delete process.env.FFPLAY_PATH
    else process.env.FFPLAY_PATH = originalFfplay
  })

  function fakeFfplay(script: string): void {
    const file = path.join(tmpDir, "ffplay")
    fs.writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 })
    process.env.FFPLAY_PATH = file
  }

  // The device's PCM arriving on the audio socket, as while something plays.
  function feedPcm(): void {
    feeder = setInterval(() => socket.emit("data", Buffer.alloc(3840)), 20)
  }

  it.skipIf(process.platform === "win32")(
    "catches an ffplay that fails once it reads audio, and leaves nothing attached",
    async () => {
      // Like ffplay with no usable host output: it only tries to open the
      // device, and fails, after reading its first input.
      fakeFfplay("head -c 1 >/dev/null\necho 'SDL could not open the audio device' >&2\nexit 1")
      feedPcm()

      await expect(startPlayback(serial, 2000)).rejects.toThrow(
        /exited right after starting \(exit code 1\).*could not open the audio device/
      )
      expect(listAudioSinks(serial)).toEqual([])
    }
  )

  it.skipIf(process.platform === "win32")(
    "returns the attached sink while ffplay keeps playing",
    async () => {
      fakeFfplay("exec cat >/dev/null")
      feedPcm()

      const sink = await startPlayback(serial, 300)
      expect(listAudioSinks(serial)).toEqual(["playback"])
      detachAudioSink(serial, "playback")
      await sink.exited
    }
  )

  it("refuses when the audio hub is not running", async () => {
    if (!probeBinary("ffplay")) return
    stopAudioHub(serial)
    await expect(startPlayback(serial, 300)).rejects.toThrow(/audio hub is not running/)
  })
})

describe("stopping a playback that is still starting", () => {
  const serial = "starting-device"
  let socket: net.Socket

  function fakePlaybackSink(): PlaybackSink {
    return {
      id: "playback",
      write: () => {},
      end: vi.fn(),
      exited: new Promise<void>(() => {}),
      exit: null,
      stderr: "",
    } as unknown as PlaybackSink
  }

  beforeEach(() => {
    socket = new EventEmitter() as unknown as net.Socket
    socket.resume = vi.fn()
    socket.off = socket.off.bind(socket)
    socket.on = socket.on.bind(socket)
    startAudioHub(serial, socket)
  })

  afterEach(() => {
    takePlaybackStopRequest(serial)
    releaseAudioSink(serial, "playback")
    stopAudioHub(serial)
  })

  it("has nothing to stop when no start is in progress", () => {
    expect(requestPlaybackStop(serial)).toBe(false)
    expect(takePlaybackStopRequest(serial)).toBe(false)
  })

  it("records a stop that arrives while start_audio_stream holds its claim", () => {
    expect(claimAudioSink(serial, "playback")).toBe(true)
    expect(requestPlaybackStop(serial)).toBe(true)
    expect(takePlaybackStopRequest(serial)).toBe(true)
    expect(takePlaybackStopRequest(serial)).toBe(false)
  })

  it("ends a sink that was attached during startup when a stop arrived meanwhile", () => {
    // startPlayback attaches the sink before its startup check; a stop during
    // that check found nothing registered and could not end it.
    claimAudioSink(serial, "playback")
    const sink = fakePlaybackSink()
    attachAudioSink(serial, sink)
    requestPlaybackStop(serial)

    expect(finishPlaybackStart(serial, sink)).toBe(false)
    expect(sink.end).toHaveBeenCalled()
    expect(listAudioSinks(serial)).toEqual([])
  })

  it("registers the sink when no stop arrived", () => {
    claimAudioSink(serial, "playback")
    const sink = fakePlaybackSink()
    attachAudioSink(serial, sink)

    expect(finishPlaybackStart(serial, sink)).toBe(true)
    expect(sink.end).not.toHaveBeenCalled()
    expect(listAudioSinks(serial)).toEqual(["playback"])
    // Registered, so a stop now finds the sink rather than being recorded.
    releaseAudioSink(serial, "playback")
    expect(requestPlaybackStop(serial)).toBe(false)
  })
})
