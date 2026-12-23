import { beforeEach, describe, it, expect, vi } from "vitest"

// Below execAdbShell too, so the tests do not depend on which one is used.
const { execAdb } = vi.hoisted(() => ({ execAdb: vi.fn() }))
vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  execAdb,
  execAdbShell: async (serial: string, command: string) =>
    (await execAdb(["-s", serial, "shell", command])).stdout.trim(),
  resolveSerial: async (serial?: string) => serial ?? "FAKE",
}))

import { AdbError } from "../src/utils/adb.js"
import { parseLsOutput, registerFileTools } from "../src/tools/files.js"

// Typical Android toybox ls -la output
const SAMPLE_LS = `total 48
drwxrwxrwx  8 root sdcard_rw  4096 2024-03-10 09:00 .
drwxr-xr-x 23 root root       4096 2024-01-01 00:00 ..
drwxrwxrwx  2 root sdcard_rw  4096 2024-03-10 08:00 DCIM
drwxrwxrwx  3 root sdcard_rw  4096 2024-02-14 12:30 Android
-rw-rw----  1 root sdcard_rw  1024 2024-03-10 09:15 notes.txt
-rw-rw----  1 root sdcard_rw 98304 2024-03-09 18:45 video.mp4
lrwxrwxrwx  1 root root          7 2024-01-01 00:00 sdcard -> /sdcard`

describe("parseLsOutput", () => {
  it("parses all entries (excluding total line)", () => {
    const entries = parseLsOutput(SAMPLE_LS)
    expect(entries.length).toBe(7) // . .. DCIM Android notes.txt video.mp4 sdcard
  })

  it("identifies directories by permissions", () => {
    const entries = parseLsOutput(SAMPLE_LS)
    const dirs = entries.filter((e) => e.isDirectory)
    expect(dirs.length).toBe(4) // . .. DCIM Android
    expect(dirs.map((d) => d.name)).toContain("DCIM")
    expect(dirs.map((d) => d.name)).toContain("Android")
  })

  it("identifies regular files", () => {
    const entries = parseLsOutput(SAMPLE_LS)
    const files = entries.filter((e) => !e.isDirectory)
    expect(files.length).toBe(3) // notes.txt video.mp4 sdcard (symlink)
  })

  it("parses file name", () => {
    const entries = parseLsOutput(SAMPLE_LS)
    const notes = entries.find((e) => e.name === "notes.txt")
    expect(notes).toBeDefined()
  })

  it("parses permissions correctly", () => {
    const entries = parseLsOutput(SAMPLE_LS)
    const notes = entries.find((e) => e.name === "notes.txt")
    expect(notes?.permissions).toBe("-rw-rw----")
  })

  it("parses owner and group", () => {
    const entries = parseLsOutput(SAMPLE_LS)
    const notes = entries.find((e) => e.name === "notes.txt")
    expect(notes?.owner).toBe("root")
    expect(notes?.group).toBe("sdcard_rw")
  })

  it("parses size as a number", () => {
    const entries = parseLsOutput(SAMPLE_LS)
    const notes = entries.find((e) => e.name === "notes.txt")
    expect(notes?.size).toBe(1024)
    const video = entries.find((e) => e.name === "video.mp4")
    expect(video?.size).toBe(98304)
  })

  it("parses date string", () => {
    const entries = parseLsOutput(SAMPLE_LS)
    const notes = entries.find((e) => e.name === "notes.txt")
    expect(notes?.date).toBe("2024-03-10 09:15")
  })

  it("strips symlink target from name", () => {
    const entries = parseLsOutput(SAMPLE_LS)
    const link = entries.find((e) => e.name === "sdcard")
    expect(link).toBeDefined()
    expect(link?.name).toBe("sdcard")
    expect(link?.name).not.toContain("->")
  })

  it("returns empty array for empty output", () => {
    expect(parseLsOutput("")).toHaveLength(0)
  })

  it("returns empty array for only a total line", () => {
    expect(parseLsOutput("total 0")).toHaveLength(0)
  })

  it("skips unrecognised lines", () => {
    const output = "total 0\nnot a valid ls line\n-rw-r--r-- 1 root root 5 2024-01-01 00:00 file.txt"
    const entries = parseLsOutput(output)
    expect(entries.length).toBe(1)
    expect(entries[0].name).toBe("file.txt")
  })

  it("handles optional SELinux suffix (.) on permissions", () => {
    const output = "total 0\n-rw-r--r--. 1 root root 10 2024-01-01 00:00 selinux.txt"
    const entries = parseLsOutput(output)
    expect(entries.length).toBe(1)
    expect(entries[0].name).toBe("selinux.txt")
    expect(entries[0].permissions).toBe("-rw-r--r--.")
  })

  it("handles optional SELinux suffix (+) on permissions", () => {
    const output = "total 0\ndrwxrwx--x+ 4 root sdcard_rw 4096 2024-01-01 00:00 shared"
    const entries = parseLsOutput(output)
    expect(entries.length).toBe(1)
    expect(entries[0].isDirectory).toBe(true)
    expect(entries[0].name).toBe("shared")
  })
})

describe("file_list", () => {
  interface Result {
    content: Array<{ text: string }>
    isError?: boolean
    structuredContent?: { count: number; entries: unknown[]; warning?: string }
  }
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<Result>>()
  registerFileTools({
    registerTool: (name: string, _config: unknown, fn: never) => { handlers.set(name, fn) },
  } as never)
  const list = () => handlers.get("file_list")!({ path: "/" })
  const failWith = (
    stdout: string, stderr: string, timedOut = false, exitCode = timedOut ? null : 1
  ) =>
    execAdb.mockRejectedValue(new AdbError(
      `ADB command failed: adb\n${timedOut ? "timed out after 30 s\n" : ""}${stderr}`,
      { stdout, stderr, timedOut, exitCode }
    ))
  const refused = (n: number) => Array.from(
    { length: n }, (_, i) => `ls: //entry${i}: Permission denied\n`
  ).join("")

  beforeEach(() => { execAdb.mockReset() })

  it("returns the readable entries with a warning about the refused ones", async () => {
    failWith(SAMPLE_LS, refused(2))
    const result = await list()
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.count).toBe(7)
    expect(result.structuredContent?.entries).toHaveLength(7)
    expect(result.structuredContent?.warning).toContain("2 ")
    expect(result.structuredContent?.warning).toContain("ls: //entry0: Permission denied")
    expect(result.structuredContent?.warning).toContain("ls: //entry1: Permission denied")
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent)
  })

  it("gives the number of messages and only the first 10", async () => {
    failWith(SAMPLE_LS, refused(25))
    const warning = (await list()).structuredContent?.warning
    expect(warning).toContain("25 ")
    expect(warning).toContain("//entry9:")
    expect(warning).not.toContain("//entry10:")
  })

  // From / on a Galaxy A04e (Android 14), where ls exits 0.
  const LS_ROOT = `total 180
drwxr-xr-x  31 root   root       4096 2026-08-10 10:16 .
drwxr-xr-x  31 root   root       4096 2026-08-10 10:16 ..
lrw-r--r--   1 root   root         11 2021-12-31 18:00 bin -> /system/bin
drwxrwx--x  72 system system     4096 2026-12-10 02:51 data
d?????????   ? ?      ?             ?                ? data_mirror
l?????????   ? ?      ?             ?                ? init -> ?
-rwxr-x---   1 root   shell        63 2021-12-31 18:00 init.container.rc
d?????????   ? ?      ?             ?                ? linkerconfig`
  const refusedRow = (name: string, type = "d") =>
    `${type}?????????   ? ?      ?             ?                ? ${name}`

  it("names the entries ls shows with ? fields, and leaves them out of the entries", async () => {
    execAdb.mockResolvedValue({ stdout: LS_ROOT, stderr: "" })
    const result = await list()
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.count).toBe(5)
    expect(result.structuredContent?.entries).toHaveLength(5)
    const [summary, ...items] = result.structuredContent!.warning!.split("\n")
    expect(summary).toContain("3 ")
    expect(items).toEqual([
      "data_mirror: could not be read", "init: could not be read", "linkerconfig: could not be read",
    ])
  })

  it("accepts ? as the type of a refused entry", async () => {
    execAdb.mockResolvedValue({ stdout: `${LS_ROOT}\n${refusedRow("odd", "?")}`, stderr: "" })
    expect((await list()).structuredContent?.warning).toContain("odd: could not be read")
  })

  it("combines refused names and messages in one warning", async () => {
    failWith(LS_ROOT, refused(2))
    const result = await list()
    expect(result.structuredContent?.count).toBe(5)
    const [summary, ...items] = result.structuredContent!.warning!.split("\n")
    expect(summary).toContain("5 ")
    expect(items).toHaveLength(5)
    expect(items).toContain("init: could not be read")
    expect(items).toContain("ls: //entry1: Permission denied")
  })

  it("shows at most 10 refused names and messages together", async () => {
    const rows = Array.from({ length: 8 }, (_, i) => refusedRow(`dir${i}`)).join("\n")
    failWith(`${SAMPLE_LS}\n${rows}`, refused(8))
    const [summary, ...items] = (await list()).structuredContent!.warning!.split("\n")
    expect(summary).toContain("16 ")
    expect(summary).toContain("first 10 shown")
    expect(items).toHaveLength(10)
  })

  it("returns no entries and the warning when every entry is refused", async () => {
    const rows = `total 0\n${refusedRow("a")}\n${refusedRow("b", "l")} -> ?`
    execAdb.mockResolvedValue({ stdout: rows, stderr: "" })
    const succeeded = await list()
    failWith(rows, refused(1))
    const failed = await list()
    for (const result of [succeeded, failed]) {
      expect(result.isError).toBeFalsy()
      expect(result.structuredContent).toMatchObject({ count: 0, entries: [] })
      expect(result.structuredContent?.warning).toContain("b: could not be read")
    }
  })

  it("has no warning when everything can be read", async () => {
    execAdb.mockResolvedValue({ stdout: SAMPLE_LS, stderr: "" })
    const result = await list()
    expect(result.structuredContent?.count).toBe(7)
    expect(result.structuredContent).not.toHaveProperty("warning")
  })

  it("reports a missing directory as an error", async () => {
    failWith("", "ls: /nope: No such file or directory\n")
    const result = await list()
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain("No such file or directory")
  })

  it("reports a listing that timed out as an error, even with entries", async () => {
    failWith(SAMPLE_LS, refused(1), true)
    const result = await list()
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain("timed out after 30 s")
  })

  it("reports adb stopped before it could exit as an error, even with entries", async () => {
    failWith(SAMPLE_LS, refused(1), false, null)
    expect((await list()).isError).toBe(true)
  })

  it("reports a lost connection as an error, even with entries", async () => {
    failWith(SAMPLE_LS, `${refused(1)}adb: device offline\n`)
    const lost = await list()
    expect(lost.isError).toBe(true)
    expect(lost.content[0].text).toContain("device offline")

    failWith(SAMPLE_LS, "")
    expect((await list()).isError).toBe(true)
  })
})
