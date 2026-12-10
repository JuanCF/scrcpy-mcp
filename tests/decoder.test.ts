import { describe, it, expect } from "vitest"
import { spawn, ChildProcess } from "child_process"
import { stopDecoder } from "../src/utils/scrcpy.js"
import { findFfmpeg, probeBinary } from "../src/utils/ffmpeg.js"

function exitWithin(proc: ChildProcess, ms: number): Promise<string> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve("still running"), ms)
    proc.once("exit", (code, signal) => {
      clearTimeout(timer)
      resolve(signal ?? `code ${code}`)
    })
  })
}

describe("stopDecoder", () => {
  it("stops an ffmpeg decoder whose stream has gone quiet", async () => {
    if (!probeBinary("ffmpeg")) return

    // The session's decoder, blocked reading an input that sends nothing: the
    // state it is in after the device stops streaming. kill() alone left it
    // running, because ffmpeg only acts on SIGTERM between reads.
    const decoder = spawn(findFfmpeg(), [
      "-hide_banner", "-loglevel", "error", "-nostats",
      "-f", "h264", "-i", "pipe:0",
      "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1",
    ])
    decoder.stdout?.resume()
    await new Promise((resolve) => setTimeout(resolve, 300))

    const exited = exitWithin(decoder, 1000)
    stopDecoder(decoder, 5000)
    // Well before the SIGKILL fallback: closing the input is what stops it.
    expect(await exited).not.toBe("still running")
    expect(decoder.signalCode).not.toBe("SIGKILL")
  })

  it.skipIf(process.platform === "win32")(
    "kills a process that ignores both SIGTERM and the end of its input",
    async () => {
      const stuck = spawn("sh", ["-c", "trap '' TERM; while :; do sleep 0.1; done"])
      await new Promise((resolve) => setTimeout(resolve, 200))

      const exited = exitWithin(stuck, 3000)
      stopDecoder(stuck, 200)
      expect(await exited).toBe("SIGKILL")
    }
  )

  it("does nothing to a decoder that already exited", async () => {
    const done = spawn(process.execPath, ["-e", ""])
    await exitWithin(done, 5000)
    expect(() => stopDecoder(done, 50)).not.toThrow()
  })
})
