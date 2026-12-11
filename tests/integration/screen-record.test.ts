import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { mkdtempSync, readFileSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { connectClient, disconnectClient, callTool, expectActionOk } from "./mcp-client.js"

// Regression coverage for screen_record_stop handing back a file that does
// not play. It used to signal only the local `adb shell` client, and the
// device then killed screenrecord before it wrote the file's index (the moov
// atom), so the pulled MP4 had frames but no index. The check is on the bytes
// so it needs no video tools on the host.

const REMOTE_PATH = "/sdcard/scrcpy-mcp-test-recording.mp4"

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** The size of the recording on the device, once it is not empty or the time is up. */
async function recordedBytes(timeoutMs: number): Promise<number> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const result = await callTool("shell_exec", {
      command: `if [ -e ${REMOTE_PATH} ]; then stat -c %s ${REMOTE_PATH}; else echo 0; fi`,
    })
    expect(result.isError, `checking the recording size failed: ${JSON.stringify(result.content)}`).toBeFalsy()
    const data = result.structuredContent as { output?: string } | undefined
    expect(data?.output, "checking the recording size returned invalid output").toMatch(/^\d+$/)
    const size = Number(data!.output)
    if (size > 0 || Date.now() >= deadline) return size
    await sleep(500)
  }
}

describe("Screen recording", () => {
  let dir = ""

  beforeAll(async () => {
    await connectClient()
    await callTool("screen_on")
    dir = mkdtempSync(join(tmpdir(), "scrcpy-mcp-record-"))
  }, 30000)

  afterAll(async () => {
    try {
      await callTool("screen_record_stop")
      await callTool("shell_exec", { command: `rm -f ${REMOTE_PATH}` })
      await callTool("key_event", { keycode: "HOME" })
    } finally {
      try {
        if (dir) rmSync(dir, { recursive: true, force: true })
      } finally {
        await disconnectClient()
      }
    }
  }, 30000)

  it("pulls a complete recording when stopped before its time limit", async ({ skip }) => {
    const started = await callTool("screen_record_start", { remotePath: REMOTE_PATH, duration: 60 })
    const start = started.structuredContent as { success?: boolean; message?: string } | undefined
    // A device without a usable encoder for screenrecord has nothing to check.
    skip(started.isError === true || start?.success !== true, `screenrecord did not start: ${JSON.stringify(started.content)}`)

    // Give it frames to write: screenrecord only encodes when the screen changes.
    for (const keycode of ["HOME", "APP_SWITCH", "HOME"]) {
      await callTool("key_event", { keycode })
      await sleep(800)
    }

    // On CI's software-rendered emulator screenrecord sometimes writes no
    // frame at all; the file stays empty and there is nothing to finish.
    const written = await recordedBytes(10000)
    skip(written === 0, "screenrecord wrote no frames on this device")

    const localPath = join(dir, "recording.mp4")
    const stopped = expectActionOk(
      await callTool("screen_record_stop", { pullToHost: true, localPath })
    )
    expect(stopped.message).not.toContain("may not play")

    const bytes = readFileSync(localPath)
    expect(bytes.length).toBeGreaterThan(0)
    expect(bytes.includes(Buffer.from("moov")), "the MP4 has no moov atom, so it does not play").toBe(true)
  }, 60000)
})
