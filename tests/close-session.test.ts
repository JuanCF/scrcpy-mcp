import { describe, it, expect, vi } from "vitest"

const calls = vi.hoisted(() => [] as string[])
const releaseKill = vi.hoisted(() => ({ fn: () => {} }))

vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  execAdb: vi.fn(async (args: string[]) => {
    calls.push(args.join(" "))
    return { stdout: "", stderr: "" }
  }),
  execAdbShell: vi.fn((serial: string, command: string) => {
    calls.push(`shell ${command}`)
    return new Promise<string>((resolve) => { releaseKill.fn = () => resolve("") })
  }),
}))

const { closeSession, serverKillCommand } = await import("../src/utils/scrcpy.js")
type Session = Parameters<typeof closeSession>[1]

describe("closeSession", () => {
  // Claude Code sends SIGKILL 0.5 s after SIGINT. Over Wi-Fi killing the
  // device server took longer than that, so the port forwarding, removed only
  // after it, was left behind in the host's adb server.
  it("removes the port forwarding before killing the device server", async () => {
    const session = { serial: "192.168.68.132:5555", scid: 0x1234 } as unknown as Session
    const closing = closeSession(session.serial, session)

    await vi.waitFor(() => expect(calls.some((c) => c.startsWith("shell "))).toBe(true))
    expect(calls[0]).toMatch(/^-s 192\.168\.68\.132:5555 forward --remove tcp:\d+$/)

    releaseKill.fn()
    await closing
    expect(calls).toHaveLength(2)
    expect(calls[1]).toBe(`shell ${serverKillCommand(0x1234)}`)
  })
})
