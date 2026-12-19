import { beforeEach, describe, expect, it, vi } from "vitest"

const execFile = vi.hoisted(() => vi.fn())

vi.mock("child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("child_process")>(),
  execFile,
}))

const { getScreenSize } = await import("../src/utils/adb.js")

function mockWmSize(stdout: string): void {
  execFile.mockImplementation((_file, _args, _options, callback) => {
    callback(null, { stdout, stderr: "" })
  })
}

beforeEach(() => {
  execFile.mockReset()
})

describe("getScreenSize", () => {
  it("uses the override size when wm size reports both sizes", async () => {
    mockWmSize("Physical size: 1440x3088\nOverride size: 1080x2316\n")

    await expect(getScreenSize("test-serial")).resolves.toEqual({
      width: 1080,
      height: 2316,
    })
  })

  it("falls back to the physical size when no override is set", async () => {
    mockWmSize("Physical size: 1440x3088\n")

    await expect(getScreenSize("test-serial")).resolves.toEqual({
      width: 1440,
      height: 3088,
    })
  })

  it("throws when neither size is present", async () => {
    mockWmSize("unknown output\n")

    await expect(getScreenSize("test-serial")).rejects.toThrow(
      "Could not parse screen size from output: unknown output"
    )
  })
})
