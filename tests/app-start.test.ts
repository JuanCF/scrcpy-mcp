import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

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

type Result = {
  isError?: boolean
  content?: Array<{ type: string; text: string }>
  structuredContent?: { source?: string; message?: string }
}
type Handler = (args: { packageName: string; serial?: string }) => Promise<Result>

const handlers = new Map<string, Handler>()
registerAppTools({
  registerTool: (name: string, _config: unknown, fn: Handler) => {
    handlers.set(name, fn)
  },
} as never)
const appStart = handlers.get("app_start")!

const SETTINGS = "com.android.settings/.Settings"
const INFO_ACTIVITY = "com.samsung.android.lool/.main.MainActivity"
const LEANBACK_ACTIVITY = "com.example.tv/.LeanbackActivity"
const LAUNCHER_CATEGORY = "android.intent.category.LAUNCHER"
const INFO_CATEGORY = "android.intent.category.INFO"
const LEANBACK_CATEGORY = "android.intent.category.LEANBACK_LAUNCHER"
const ACTIVITY_CATEGORIES = [LAUNCHER_CATEGORY, INFO_CATEGORY, LEANBACK_CATEGORY] as const
const QUERY_ACTIVITIES = "cmd package query-activities"

type ActivityCategory = typeof ACTIVITY_CATEGORIES[number]

function activitiesOutput(components: string[]): string {
  if (components.length === 0) return "No activities found\n"
  return `${components.length} activities found:\n` + components.map((component, index) =>
    `  Activity #${index}:\n    ${component}\n`
  ).join("")
}

function mockActivities(activities: Partial<Record<ActivityCategory, string[]>>): void {
  adb.execAdbShell.mockImplementation(async (_serial: string, command: string) => {
    if (!command.startsWith(QUERY_ACTIVITIES)) return ""
    const category = ACTIVITY_CATEGORIES.find((candidate) =>
      command.includes(`-c ${candidate} `)
    )
    if (!category) throw new Error(`Unexpected activity query in test: ${command}`)
    return activitiesOutput(activities[category] ?? [])
  })
}

function shellCommands(): string[] {
  return adb.execAdbShell.mock.calls.map((call) => call[1] as string)
}

function queryCommands(): string[] {
  return shellCommands().filter((command) => command.startsWith(QUERY_ACTIVITIES))
}

function amStartCommands(): string[] {
  return adb.execAdb.mock.calls.map((call) => (call[0] as string[])[3])
}

function resultText(result: Result): string {
  return result.content?.map((item) => item.text).join("\n") ?? ""
}

beforeEach(() => {
  vi.clearAllMocks()
  scrcpy.hasActiveSession.mockReturnValue(false)
  mockActivities({ [LAUNCHER_CATEGORY]: [SETTINGS] })
  adb.execAdb.mockResolvedValue({ stdout: "Starting: Intent { ... }", stderr: "" })
})

describe("app_start", () => {
  it("launches a regular app through scrcpy with a session", async () => {
    scrcpy.hasActiveSession.mockReturnValue(true)

    const result = await appStart({ packageName: "com.android.settings" })

    expect(result.structuredContent?.source).toBe("scrcpy")
    expect(scrcpy.startAppViaScrcpy).toHaveBeenCalledWith("test-serial", "com.android.settings")
    expect(adb.execAdb).not.toHaveBeenCalled()
  })

  it("reports a misspelled package with a session without requesting a launch", async () => {
    scrcpy.hasActiveSession.mockReturnValue(true)
    mockActivities({})

    const result = await appStart({ packageName: "com.android.setings" })

    expect(result.isError).toBe(true)
    expect(queryCommands()).toHaveLength(3)
    expect(scrcpy.startAppViaScrcpy).not.toHaveBeenCalled()
    expect(adb.execAdb).not.toHaveBeenCalled()
  })

  it("reports an installed package without a launchable activity with a session", async () => {
    scrcpy.hasActiveSession.mockReturnValue(true)
    mockActivities({})

    const result = await appStart({ packageName: "com.android.systemui" })

    expect(result.isError).toBe(true)
    expect(queryCommands()).toHaveLength(3)
    expect(scrcpy.startAppViaScrcpy).not.toHaveBeenCalled()
    expect(adb.execAdb).not.toHaveBeenCalled()
  })

  it("reports a misspelled package without a session without requesting a launch", async () => {
    mockActivities({})

    const result = await appStart({ packageName: "com.android.setings" })

    expect(result.isError).toBe(true)
    expect(queryCommands()).toHaveLength(3)
    expect(scrcpy.startAppViaScrcpy).not.toHaveBeenCalled()
    expect(adb.execAdb).not.toHaveBeenCalled()
  })

  it("names the package and app_list in the no-launchable-activity error", async () => {
    mockActivities({})

    const result = await appStart({ packageName: "com.android.setings" })

    expect(resultText(result)).toContain("com.android.setings")
    expect(resultText(result)).toContain("app_list")
  })

  it.each([false, true])("launches an info-only app (session: %s)", async (withSession) => {
    scrcpy.hasActiveSession.mockReturnValue(withSession)
    mockActivities({ [INFO_CATEGORY]: [INFO_ACTIVITY] })

    const result = await appStart({ packageName: "com.samsung.android.lool" })

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent?.source).toBe(withSession ? "scrcpy" : "adb")
    if (withSession) {
      expect(scrcpy.startAppViaScrcpy).toHaveBeenCalledWith("test-serial", "com.samsung.android.lool")
    } else {
      const commands = amStartCommands()
      expect(commands).toHaveLength(1)
      expect(commands[0]).toContain(`-c ${INFO_CATEGORY} `)
      expect(commands[0]).toContain(`-n '${INFO_ACTIVITY}'`)
    }
  })

  it.each([false, true])("launches a leanback-only app (session: %s)", async (withSession) => {
    scrcpy.hasActiveSession.mockReturnValue(withSession)
    mockActivities({ [LEANBACK_CATEGORY]: [LEANBACK_ACTIVITY] })

    const result = await appStart({ packageName: "com.example.tv" })

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent?.source).toBe(withSession ? "scrcpy" : "adb")
    if (withSession) {
      expect(scrcpy.startAppViaScrcpy).toHaveBeenCalledWith("test-serial", "com.example.tv")
    } else {
      const commands = amStartCommands()
      expect(commands).toHaveLength(1)
      expect(commands[0]).toContain(`-c ${LEANBACK_CATEGORY} `)
      expect(commands[0]).toContain(`-n '${LEANBACK_ACTIVITY}'`)
    }
  })

  it.each([INFO_CATEGORY, LEANBACK_CATEGORY])(
    "force-stops and cleanly launches a %s-only app",
    async (category) => {
      scrcpy.hasActiveSession.mockReturnValue(true)
      const component = category === INFO_CATEGORY ? INFO_ACTIVITY : LEANBACK_ACTIVITY
      mockActivities({ [category]: [component] })

      const result = await appStart({ packageName: "+com.example.app" })

      expect(result.isError).not.toBe(true)
      expect(result.structuredContent?.source).toBe("adb")
      expect(shellCommands()).toContain("am force-stop com.example.app")
      expect(scrcpy.startAppViaScrcpy).not.toHaveBeenCalled()
      const commands = amStartCommands()
      expect(commands).toHaveLength(1)
      expect(commands[0]).toContain(`-c ${category} `)
      expect(commands[0]).toContain(`-f 0x10008000 -n '${component}'`)
    }
  )

  it("launches the first package activity when a category has several matches", async () => {
    mockActivities({
      [LAUNCHER_CATEGORY]: ["com.example.app/.FirstActivity", "com.example.app/.SecondActivity"],
    })

    const result = await appStart({ packageName: "com.example.app" })

    expect(result.isError).not.toBe(true)
    expect(amStartCommands()).toEqual([
      expect.stringContaining("-n 'com.example.app/.FirstActivity'"),
    ])
  })

  it("launches through scrcpy when the activity check is unsupported", async () => {
    scrcpy.hasActiveSession.mockReturnValue(true)
    adb.execAdbShell.mockResolvedValue("Unknown command: query-activities")
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    onTestFinished(() => log.mockRestore())

    const result = await appStart({ packageName: "com.android.settings" })

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent?.source).toBe("scrcpy")
    expect(scrcpy.startAppViaScrcpy).toHaveBeenCalledWith("test-serial", "com.android.settings")
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("Unknown command: query-activities")
    )
  })

  it("reuses the activity for the ADB fallback when scrcpy fails", async () => {
    scrcpy.hasActiveSession.mockReturnValue(true)
    scrcpy.startAppViaScrcpy.mockRejectedValueOnce(new Error("control socket closed"))

    const result = await appStart({ packageName: "com.android.settings" })

    expect(result.structuredContent?.source).toBe("adb")
    expect(queryCommands()).toHaveLength(1)
    expect(amStartCommands()).toEqual([expect.stringContaining(`-f 0x10200000 -n '${SETTINGS}'`)])
  })

  it("goes through ADB with CLEAR_TASK for a + launch, even with a session", async () => {
    scrcpy.hasActiveSession.mockReturnValue(true)

    const result = await appStart({ packageName: "+com.android.settings" })

    expect(result.structuredContent?.source).toBe("adb")
    expect(scrcpy.startAppViaScrcpy).not.toHaveBeenCalled()
    expect(shellCommands()).toContain("am force-stop com.android.settings")
    expect(amStartCommands()).toEqual([expect.stringContaining(`-f 0x10008000 -n '${SETTINGS}'`)])
  })

  it("never launches through monkey when query-activities works", async () => {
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

  it("falls back to monkey and restores auto-rotate when query-activities is missing", async () => {
    adb.execAdbShell.mockImplementation(async (_serial: string, command: string) => {
      if (command.startsWith(QUERY_ACTIVITIES)) return "Unknown command: query-activities"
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
