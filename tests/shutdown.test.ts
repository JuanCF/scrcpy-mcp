import { describe, it, expect, vi } from "vitest"
import { EventEmitter } from "events"
import { installShutdownHandlers } from "../src/utils/shutdown.js"

function setup(cleanup: () => Promise<void>, timeoutMs = 1000) {
  const input = new EventEmitter()
  const signals = new EventEmitter()
  const exited = new Promise<number>((resolve) => {
    installShutdownHandlers({ input, signals, cleanup, exit: resolve, timeoutMs })
  })
  return { input, signals, exited }
}

describe("installShutdownHandlers", () => {
  it("cleans up and exits when stdin ends", async () => {
    const cleanup = vi.fn(async () => {})
    const { input, exited } = setup(cleanup)
    input.emit("end")
    expect(await exited).toBe(0)
    expect(cleanup).toHaveBeenCalledTimes(1)
  })

  it.each(["SIGTERM", "SIGINT", "SIGHUP"])("cleans up and exits on %s", async (signal) => {
    const cleanup = vi.fn(async () => {})
    const { signals, exited } = setup(cleanup)
    signals.emit(signal)
    expect(await exited).toBe(0)
    expect(cleanup).toHaveBeenCalledTimes(1)
  })

  it("cleans up once when stdin ends, closes and a signal arrives", async () => {
    let finish!: () => void
    const cleanup = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    const exit = vi.fn()
    const input = new EventEmitter()
    const signals = new EventEmitter()
    installShutdownHandlers({ input, signals, cleanup, exit, timeoutMs: 1000 })
    input.emit("end")
    input.emit("close")
    signals.emit("SIGTERM")
    finish()
    await vi.waitFor(() => expect(exit).toHaveBeenCalledTimes(1))
    expect(cleanup).toHaveBeenCalledTimes(1)
  })

  it("exits even when the clean-up fails", async () => {
    const { input, exited } = setup(async () => { throw new Error("adb is gone") })
    input.emit("close")
    expect(await exited).toBe(0)
  })

  it("exits when the clean-up hangs past the timeout", async () => {
    const start = Date.now()
    const { input, exited } = setup(() => new Promise<void>(() => {}), 100)
    input.emit("end")
    expect(await exited).toBe(0)
    expect(Date.now() - start).toBeGreaterThanOrEqual(90)
  })

  it("does nothing until the client goes away", async () => {
    const cleanup = vi.fn(async () => {})
    const exit = vi.fn()
    installShutdownHandlers({
      input: new EventEmitter(), signals: new EventEmitter(), cleanup, exit,
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(cleanup).not.toHaveBeenCalled()
    expect(exit).not.toHaveBeenCalled()
  })
})
