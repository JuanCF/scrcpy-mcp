import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { mkdtempSync, readFileSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { connectClient, disconnectClient, callTool, expectActionOk } from "./mcp-client.js"
import { screenrecordPattern } from "../../src/tools/vision.js"

// TEMPORARY diagnostics for CI (Android 11 emulator), removed before merge.
async function diag(label: string): Promise<string> {
  const pattern = screenrecordPattern(REMOTE_PATH)
  const command = [
    "echo sdk=$(getprop ro.build.version.sdk) toybox=$(toybox --version 2>&1)",
    "ps -A -o PID,PPID,S,ARGS | grep -i screenrec | grep -v grep",
    `echo pgrep: $(pgrep -f -l '${pattern}')`,
    "for p in $(pidof screenrecord); do echo pid=$p; grep -E 'State|SigIgn|SigCgt|SigBlk' /proc/$p/status; done",
    `ls -l ${REMOTE_PATH} 2>&1`,
  ].join("; ")
  const result = await callTool("shell_exec", { command })
  const text = `--- DIAG ${label} @${new Date().toISOString()}\n${(result.structuredContent as { output?: string } | undefined)?.output ?? JSON.stringify(result.content)}\n`
  process.stderr.write(text)
  return text
}

// Regression coverage for screen_record_stop handing back a file that does
// not play. It used to signal only the local `adb shell` client, and the
// device then killed screenrecord before it wrote the file's index (the moov
// atom), so the pulled MP4 had frames but no index. The check is on the bytes
// so it needs no video tools on the host.

const REMOTE_PATH = "/sdcard/scrcpy-mcp-test-recording.mp4"

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe("Screen recording", () => {
  let dir: string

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
      rmSync(dir, { recursive: true, force: true })
      await disconnectClient()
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

    const localPath = join(dir, "recording.mp4")
    let report = await diag("before stop")
    const t0 = Date.now()
    const stopped = expectActionOk(
      await callTool("screen_record_stop", { pullToHost: true, localPath })
    )
    report += `--- stop took ${Date.now() - t0} ms: ${stopped.message}\n`
    process.stderr.write(`--- stop took ${Date.now() - t0} ms: ${stopped.message}\n`)
    for (let i = 0; i < 10; i++) {
      report += await diag(`after stop +${i * 2}s`)
      await sleep(2000)
    }
    const pulled = readFileSync(localPath)
    report += `--- pulled ${pulled.length} bytes, moov=${pulled.includes(Buffer.from("moov"))}\n`
    process.stderr.write(`--- pulled ${pulled.length} bytes, moov=${pulled.includes(Buffer.from("moov"))}\n`)
    expect(stopped.message, report).not.toContain("may not play")

    const bytes = readFileSync(localPath)
    expect(bytes.length).toBeGreaterThan(0)
    expect(bytes.includes(Buffer.from("moov")), "the MP4 has no moov atom, so it does not play").toBe(true)
  }, 120000)
})
