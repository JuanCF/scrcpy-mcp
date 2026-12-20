import { EventEmitter } from "events"
import type { ChildProcess } from "child_process"
import { describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  execAdbShell: vi.fn<(serial: string, command: string) => Promise<string>>(),
  stopAllSessions: vi.fn<() => Promise<void>>(),
  stopAllMjpegServers: vi.fn<() => void>(),
  discardAllClips: vi.fn<() => Promise<void>>(),
  finishAllRecordings: vi.fn<() => Promise<void>>(),
  refuseNewAudioProcesses: vi.fn<() => void>(),
}))

vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  execAdbShell: mocks.execAdbShell,
}))
vi.mock("../src/utils/scrcpy.js", () => ({ stopAllSessions: mocks.stopAllSessions }))
vi.mock("../src/utils/mjpeg.js", () => ({ stopAllMjpegServers: mocks.stopAllMjpegServers }))
vi.mock("../src/utils/audio.js", () => ({
  discardAllClips: mocks.discardAllClips,
  finishAllRecordings: mocks.finishAllRecordings,
  refuseNewAudioProcesses: mocks.refuseNewAudioProcesses,
}))

const { recordingSessions } = await import("../src/utils/screen-record.js")
const { stopEverything } = await import("../src/utils/shutdown.js")

describe("stopEverything screen recordings", () => {
  it("sends the device signal before other cleanup and waits for local adb", async () => {
    const events: string[] = []
    const proc = Object.assign(new EventEmitter(), { kill: vi.fn() })
    recordingSessions.set("DEVICE", {
      proc: proc as unknown as ChildProcess,
      remotePath: "/sdcard/shutdown-order.mp4",
      generation: 1,
    })
    mocks.execAdbShell.mockImplementation(async (serial) => {
      events.push(`signal:${serial}`)
      return "signalled"
    })
    mocks.refuseNewAudioProcesses.mockImplementation(() => { events.push("refuse-audio") })
    mocks.stopAllMjpegServers.mockImplementation(() => { events.push("streams") })
    mocks.stopAllSessions.mockImplementation(async () => { events.push("sessions") })
    mocks.discardAllClips.mockImplementation(async () => { events.push("clips") })
    mocks.finishAllRecordings.mockImplementation(async () => { events.push("audio-recordings") })

    let settled = false
    const stopping = stopEverything()
    stopping.then(() => { settled = true }, () => { settled = true })
    await new Promise((resolve) => setImmediate(resolve))

    expect(events[0]).toBe("signal:DEVICE")
    expect(events.indexOf("signal:DEVICE")).toBeLessThan(events.indexOf("streams"))
    expect(events.indexOf("signal:DEVICE")).toBeLessThan(events.indexOf("sessions"))
    expect(settled).toBe(false)
    expect(proc.kill).not.toHaveBeenCalled()

    proc.emit("close", 0, null)
    await expect(stopping).resolves.toBeUndefined()
    expect(events).toContain("streams")
    expect(events).toContain("sessions")
  })
})
