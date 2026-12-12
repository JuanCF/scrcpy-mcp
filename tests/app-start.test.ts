import { beforeEach, describe, expect, it, vi } from "vitest"

// Routes through the registered app_start handler, with adb and the scrcpy
// session replaced, to pin which path each kind of launch takes.
const adb = vi.hoisted(() => ({
  execAdb: vi.fn(),
  execAdbShell: vi.fn(),
  resolveSerial: vi.fn(async () => "test-serial"),
}))
const scrcpy = vi.hoisted(() => ({
  hasActiveSession: vi.fn(() => false),
  startAppViaScrcpy: vi.fn(async () => {}),
}))

vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  ...adb,
}))
vi.mock("../src/utils/scrcpy.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/scrcpy.js")>(),
  ...scrcpy,
}))

const { registerAppTools } = await import("../src/tools/apps.js")

type Result = { isError?: boolean; structuredContent?: { source?: string; message?: string } }
type Handler = (args: { packageName: string; serial?: string }) => Promise<Result>

const handlers = new Map<string, Handler>()
registerAppTools({
  registerTool: (name: string, _config: unknown, fn: Handler) => {
    handlers.set(name, fn)
  },
} as never)
const appStart = handlers.get("app_start")!

const SETTINGS = "com.android.settings/.Settings"

function shellCommands(): string[] {
  return adb.execAdbShell.mock.calls.map((call) => call[1] as string)
}

function amStartCommands(): string[] {
  return adb.execAdb.mock.calls.map((call) => (call[0] as string[])[3])
}

beforeEach(() => {
  vi.clearAllMocks()
  scrcpy.hasActiveSession.mockReturnValue(false)
  adb.execAdbShell.mockImplementation(async (_serial: string, command: string) =>
    command.startsWith("cmd package resolve-activity")
      ? `priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=true\n${SETTINGS}`
      : ""
  )
  adb.execAdb.mockResolvedValue({ stdout: "Starting: Intent { ... }", stderr: "" })
})

describe("app_start", () => {
  it("uses scrcpy for a plain launch with a session", async () => {
    scrcpy.hasActiveSession.mockReturnValue(true)

    const result = await appStart({ packageName: "com.android.settings" })

    expect(result.structuredContent?.source).toBe("scrcpy")
    expect(scrcpy.startAppViaScrcpy).toHaveBeenCalledWith("test-serial", "com.android.settings")
    expect(adb.execAdb).not.toHaveBeenCalled()
  })

  it("goes through ADB with CLEAR_TASK for a + launch, even with a session", async () => {
    scrcpy.hasActiveSession.mockReturnValue(true)

    const result = await appStart({ packageName: "+com.android.settings" })

    expect(result.structuredContent?.source).toBe("adb")
    expect(scrcpy.startAppViaScrcpy).not.toHaveBeenCalled()
    expect(shellCommands()[0]).toBe("am force-stop com.android.settings")
    expect(amStartCommands()).toEqual([expect.stringContaining(`-f 0x10008000 -n '${SETTINGS}'`)])
  })

  it("falls back to ADB without CLEAR_TASK when scrcpy fails", async () => {
    scrcpy.hasActiveSession.mockReturnValue(true)
    scrcpy.startAppViaScrcpy.mockRejectedValueOnce(new Error("control socket closed"))

    const result = await appStart({ packageName: "com.android.settings" })

    expect(result.structuredContent?.source).toBe("adb")
    expect(amStartCommands()).toEqual([expect.stringContaining(`-f 0x10200000 -n '${SETTINGS}'`)])
  })

  it("never launches through monkey when resolve-activity works", async () => {
    await appStart({ packageName: "com.android.settings" })

    expect(shellCommands().some((command) => command.startsWith("monkey"))).toBe(false)
  })

  it("reports a launch am rejects on stderr, though it exits 0", async () => {
    adb.execAdb.mockResolvedValueOnce({
      stdout: "Starting: Intent { ... }",
      stderr: "Error type 3\nError: Activity class {com.android.settings/com.android.settings.Settings} does not exist.",
    })

    const result = await appStart({ packageName: "com.android.settings" })

    expect(result.isError).toBe(true)
  })

  it("reports a package without a launcher activity", async () => {
    adb.execAdbShell.mockImplementation(async (_serial: string, command: string) =>
      command.startsWith("cmd package resolve-activity") ? "No activity found" : ""
    )

    const result = await appStart({ packageName: "com.android.shell" })

    expect(result.isError).toBe(true)
    expect(adb.execAdb).not.toHaveBeenCalled()
  })

  it("falls back to monkey and restores auto-rotate where resolve-activity is missing", async () => {
    adb.execAdbShell.mockImplementation(async (_serial: string, command: string) => {
      if (command.startsWith("cmd package resolve-activity")) return "Unknown command: resolve-activity"
      if (command === "settings get system accelerometer_rotation") return "0"
      return ""
    })

    const result = await appStart({ packageName: "com.android.settings" })

    expect(result.structuredContent?.source).toBe("adb")
    const commands = shellCommands()
    const monkey = commands.findIndex((command) => command.startsWith("monkey -p com.android.settings"))
    expect(monkey).toBeGreaterThan(-1)
    expect(commands.slice(monkey + 1)).toContain("settings put system accelerometer_rotation 0")
  })
})
