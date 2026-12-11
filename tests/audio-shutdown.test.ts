import { describe, it, expect, vi } from "vitest"
import * as os from "os"
import * as path from "path"

const spawn = vi.hoisted(() => vi.fn())
const execFileSync = vi.hoisted(() => vi.fn())

vi.mock("child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("child_process")>(),
  spawn,
  execFileSync,
}))

const {
  createClipSink,
  createPlaybackSink,
  createRecordingSink,
  refuseNewAudioProcesses,
} = await import("../src/utils/audio.js")

describe("refuseNewAudioProcesses", () => {
  it("makes every audio sink factory throw without spawning a process", () => {
    refuseNewAudioProcesses()
    const outputPath = path.join(os.tmpdir(), "scrcpy-mcp-refused.wav")

    expect(() => createRecordingSink("test-serial", outputPath)).toThrow("shutting down")
    expect(() => createClipSink("test-serial", "wav")).toThrow("shutting down")
    expect(() => createClipSink("test-serial")).toThrow("shutting down")
    expect(() => createPlaybackSink("test-serial")).toThrow("shutting down")
    expect(spawn).not.toHaveBeenCalled()
    expect(execFileSync).not.toHaveBeenCalled()
  })
})
