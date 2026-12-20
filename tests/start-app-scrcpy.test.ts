import { afterEach, describe, expect, it, vi } from "vitest"

const adb = vi.hoisted(() => ({
  execAdb: vi.fn(),
  execAdbShell: vi.fn(),
  resolveSerial: vi.fn(async () => "test-serial"),
}))

vi.mock("../src/utils/adb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/utils/adb.js")>(),
  ...adb,
}))

const {
  closeSession,
  getSession,
  serializeStartApp,
  startAppViaScrcpy,
  __resetScrcpyDetectionCachesForTests,
  __storeSessionForTests,
} = await import("../src/utils/scrcpy.js")
type ScrcpySession = Parameters<typeof __storeSessionForTests>[0]

const SERIAL = "test-serial"
const PACKAGE_NAME = "com.android.settings"
const originalVersion = process.env.SCRCPY_SERVER_VERSION

function storeSession(version: string) {
  process.env.SCRCPY_SERVER_VERSION = version
  __resetScrcpyDetectionCachesForTests()

  const writes: Buffer[] = []
  const controlSocket = {
    destroyed: false,
    write: vi.fn((message: Buffer) => {
      writes.push(Buffer.from(message))
    }),
    destroy: vi.fn(),
  }
  const session = {
    serial: SERIAL,
    scid: 1,
    controlSocket,
    videoSocket: null,
    audioSocket: null,
    videoProcess: null,
    viewerProcess: null,
  } as unknown as ScrcpySession
  __storeSessionForTests(session)
  return { writes }
}

afterEach(async () => {
  const session = getSession(SERIAL)
  if (session) await closeSession(SERIAL, session)
  if (originalVersion === undefined) {
    delete process.env.SCRCPY_SERVER_VERSION
  } else {
    process.env.SCRCPY_SERVER_VERSION = originalVersion
  }
  __resetScrcpyDetectionCachesForTests()
})

describe("startAppViaScrcpy", () => {
  it("rejects scrcpy 2.7 by version without writing to the control socket", async () => {
    const { writes } = storeSession("2.7")

    await expect(startAppViaScrcpy(SERIAL, PACKAGE_NAME)).rejects.toThrow("2.7")
    expect(writes).toEqual([])
  })

  it.each(["3.0", "4.0"])("writes START_APP with scrcpy %s", async (version) => {
    const { writes } = storeSession(version)

    await startAppViaScrcpy(SERIAL, PACKAGE_NAME)

    expect(writes).toEqual([serializeStartApp(PACKAGE_NAME)])
  })
})
