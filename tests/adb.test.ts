import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import { afterAll, beforeAll, describe, it, expect, vi } from "vitest"
import { isNetworkSerial, isNetworkTransport, parseDeviceList } from "../src/utils/adb.js"

describe("parseDeviceList", () => {
  it("parses Unix LF output", () => {
    const stdout =
      "List of devices attached\n" +
      "emulator-5554          device " +
      "product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 " +
      "device:emu64xa transport_id:1\n\n"

    expect(parseDeviceList(stdout)).toEqual([
      {
        serial: "emulator-5554",
        state: "device",
        model: "sdk_gphone64_x86_64",
        product: "sdk_gphone64_x86_64",
        transportId: "1",
      },
    ])
  })

  // Regression: Windows adb emits CRLF and can place a stray CR inside the
  // device line. JavaScript's `.` does not match `\r`, so the anchored
  // `(.*)$` in the line regex failed and every device was dropped — the
  // server reported "No Android devices connected" with a device attached.
  it("parses Windows CRLF output, including a mid-line carriage return", () => {
    const stdout =
      "List of devices attached\r\n" +
      "ABCD1234EFGH5678        device " +
      "product:generic_device\r model:Test_Model device:generic " +
      "transport_id:1\r\n\r\n"

    expect(parseDeviceList(stdout)).toEqual([
      {
        serial: "ABCD1234EFGH5678",
        state: "device",
        model: "Test_Model",
        product: "generic_device",
        transportId: "1",
      },
    ])
  })

  it("returns an empty list when no devices are attached", () => {
    expect(parseDeviceList("List of devices attached\r\n\r\n")).toEqual([])
    expect(parseDeviceList("List of devices attached\n\n")).toEqual([])
  })

  it("preserves non-device states so callers can report them", () => {
    const stdout =
      "List of devices attached\r\n" +
      "ABC123                 unauthorized transport_id:2\r\n" +
      "DEF456                 offline product:x model:y device:z " +
      "transport_id:3\r\n"

    const devices = parseDeviceList(stdout)
    expect(devices.map((d) => [d.serial, d.state])).toEqual([
      ["ABC123", "unauthorized"],
      ["DEF456", "offline"],
    ])
  })

  // Regression: "no permissions" is a multi-word adb device state.  The old
  // regex captured only "no" as the state and left "permissions ..." in the
  // info blob, so callers saw state "no" instead of "no permissions".
  it("preserves the multi-word 'no permissions' state", () => {
    const stdout =
      "List of devices attached\r\n" +
      "1234567890abcdef       no permissions usb:1 " +
      "product:sample_product model:sample_model device:sample " +
      "transport_id:1\r\n"

    expect(parseDeviceList(stdout)).toEqual([
      {
        serial: "1234567890abcdef",
        state: "no permissions",
        model: "sample_model",
        product: "sample_product",
        transportId: "1",
      },
    ])
  })

  it("parses multiple attached devices", () => {
    const stdout =
      "List of devices attached\r\n" +
      "SERIAL1                device product:p1 model:m1 device:d1 " +
      "transport_id:1\r\n" +
      "SERIAL2                device product:p2 model:m2 device:d2 " +
      "transport_id:2\r\n\r\n"

    expect(parseDeviceList(stdout).map((d) => d.serial)).toEqual(["SERIAL1", "SERIAL2"])
  })

  it("parses a line with only serial and state, no trailing metadata", () => {
    const stdout =
      "List of devices attached\r\n" +
      "ABC123                 unauthorized\r\n\r\n"

    const devices = parseDeviceList(stdout)
    expect(devices).toEqual([
      {
        serial: "ABC123",
        state: "unauthorized",
      },
    ])
  })
})

describe("isNetworkSerial", () => {
  it("recognises adb connect addresses and wireless-debugging names", () => {
    expect(isNetworkSerial("192.168.68.132:5555")).toBe(true)
    expect(isNetworkSerial("phone.local:5555")).toBe(true)
    expect(isNetworkSerial("[fe80::1]:5555")).toBe(true)
    expect(isNetworkSerial("192.168.68.132")).toBe(true)
    expect(isNetworkSerial("[fe80::1]")).toBe(true)
    expect(isNetworkSerial("adb-R83W50SCEDM-Ab12Cd._adb-tls-connect._tcp")).toBe(true)
  })

  it("does not take USB or emulator serials for network ones", () => {
    expect(isNetworkSerial("R83W50SCEDM")).toBe(false)
    expect(isNetworkSerial("emulator-5554")).toBe(false)
    expect(isNetworkSerial("A1NGAR1830201240")).toBe(false)
  })
})

describe("isNetworkTransport", () => {
  const fails = async (): Promise<string> => { throw new Error("no device") }

  it("does not ask adb when the selector says it is a network device", async () => {
    expect(await isNetworkTransport("192.168.68.132:5555", fails)).toBe(true)
  })

  it("asks adb which connection a host without its port picks", async () => {
    // adb -s phone.local get-serialno answers with the connection's serial.
    expect(await isNetworkTransport("phone.local", async () => "phone.local:5555")).toBe(true)
    expect(await isNetworkTransport("R83W50SCEDM", async () => "R83W50SCEDM")).toBe(false)
  })

  it("takes a selector adb cannot resolve for USB", async () => {
    expect(await isNetworkTransport("R83W50SCEDM", fails)).toBe(false)
  })
})

describe.skipIf(process.platform === "win32")("execAdb failures", () => {
  type Adb = typeof import("../src/utils/adb.js")
  const originalAdb = process.env.ADB_PATH
  let tmpDir: string
  let adb: Adb
  let missing: Adb

  // ADB_PATH is read when constants.ts loads, so load the module afresh.
  const loadWith = async (adbPath: string): Promise<Adb> => {
    process.env.ADB_PATH = adbPath
    vi.resetModules()
    return import("../src/utils/adb.js")
  }

  const failure = async (module: Adb, args: string[], timeout?: number) => {
    const error = await module.execAdb(args, timeout).then(
      () => { throw new Error("execAdb did not fail") },
      (reason: unknown) => reason
    )
    expect(error).toBeInstanceOf(module.AdbError)
    return error as InstanceType<Adb["AdbError"]>
  }

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "scrcpy-mcp-exec-adb-"))
    const script = path.join(tmpDir, "adb")
    fs.writeFileSync(script, '#!/bin/sh\neval "$1"\n', { mode: 0o755 })
    missing = await loadWith(path.join(tmpDir, "no-such-adb"))
    adb = await loadWith(script)
  })

  afterAll(() => {
    if (originalAdb === undefined) delete process.env.ADB_PATH
    else process.env.ADB_PATH = originalAdb
    fs.rmSync(tmpDir, { recursive: true, force: true })
    vi.resetModules()
  })

  it("keeps the output of a command stopped by its limit, and says which limit", async () => {
    const error = await failure(adb, ["echo out; echo problem >&2; exec sleep 30"], 1000)
    expect(error.timedOut).toBe(true)
    expect(error.exitCode).toBeNull()
    expect(error.stdout).toBe("out\n")
    expect(error.stderr).toBe("problem\n")
    expect(error.message).toContain("timed out after 1 s")
    expect(error.message).toContain("problem")
    expect(error.cause).toMatchObject({ killed: true })
  })

  it("keeps the output of a command that fails, not marked as timed out", async () => {
    const error = await failure(adb, ["echo out; echo problem >&2; exit 1"])
    expect(error.timedOut).toBe(false)
    expect(error.exitCode).toBe(1)
    expect(error.stdout).toBe("out\n")
    expect(error.stderr).toBe("problem\n")
    expect(error.message).toContain("problem")
    expect(error.message).not.toContain("timed out")
    expect(error.cause).toMatchObject({ code: 1 })
  })

  it("has no exit status when the output is too long or a signal stops the command", async () => {
    const tooLong = await failure(adb, ["echo problem >&2; exec head -c 60000000 /dev/zero"])
    expect(tooLong.cause).toMatchObject({ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" })
    const killed = await failure(adb, ["echo out; kill -9 $$"])
    expect(killed.cause).toMatchObject({ signal: "SIGKILL" })
    for (const error of [tooLong, killed]) {
      expect(error.exitCode).toBeNull()
      expect(error.timedOut).toBe(false)
      expect(error.stdout).not.toBe("")
    }
  })

  it("reports a missing binary, not marked as timed out", async () => {
    const error = await failure(missing, ["devices"])
    expect(error.timedOut).toBe(false)
    expect(error.exitCode).toBeNull()
    expect(error.stdout).toBe("")
    expect(error.stderr).toBe("")
    expect(error.message).toContain("ENOENT")
    expect(error.cause).toMatchObject({ code: "ENOENT" })
  })
})
