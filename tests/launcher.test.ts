import { describe, it, expect } from "vitest"
import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import {
  buildServerArgs,
  serverKillCommand,
  formatConnectFailure,
  formatServerExitAfterConnect,
  launcherFailedToStart,
  type AudioSourceName,
} from "../src/utils/scrcpy.js"
import { launcherEnabled, withLauncherJar } from "../src/utils/launcher.js"
import { LAUNCHER_JAR_BASE64 } from "../src/utils/launcher-jar.js"
import {
  SCRCPY_LAUNCHER_ARGS_ENV,
  SCRCPY_LAUNCHER_CLASS,
  SCRCPY_LAUNCHER_PATH_LOCAL,
  SCRCPY_SERVER_PATH_LOCAL,
} from "../src/utils/constants.js"

// Everything after `adb -s <serial> shell`, as the device shell receives it.
function deviceCommand(args: string[]): string[] {
  return args.slice(3)
}

// The words of the app_process command line, i.e. what ends up in
// /proc/self/cmdline. Variable assignments before it are the environment.
function commandLine(args: string[]): string[] {
  const command = deviceCommand(args)
  return command.slice(command.indexOf("app_process"))
}

function launcherOptions(args: string[]): string[] {
  const prefix = `${SCRCPY_LAUNCHER_ARGS_ENV}='`
  const assignment = deviceCommand(args).find((arg) => arg.startsWith(prefix))
  if (!assignment) throw new Error("no launcher variable")
  return assignment.slice(prefix.length, -1).split(" ")
}

describe("buildServerArgs through the launcher", () => {
  const options = {
    maxSize: 800,
    audio: true,
    audioSource: "playback" as const,
    audioDup: true,
    stayAwake: true,
    screenOffTimeout: 600,
  }

  it.each(["3.3.4", "4.1"])(
    "keeps the command line short and passes the server options unchanged (%s)",
    (version) => {
      const direct = buildServerArgs("SERIAL", 0x1234, version, options, "direct")
      const launched = buildServerArgs("SERIAL", 0x1234, version, options, "launcher")

      // The launcher ignores its arguments; scid is only there for killServer.
      expect(commandLine(launched)).toEqual([
        "app_process", "/", SCRCPY_LAUNCHER_CLASS, "scid=00001234",
      ])
      // Some Samsung firmwares abort past ~140 bytes of command line.
      expect(commandLine(launched).join(" ").length).toBeLessThan(64)

      const directOptions = commandLine(direct).slice(3)
      expect(launcherOptions(launched)).toEqual(directOptions)
    }
  )

  it("keeps the server jar first on the classpath", () => {
    // The server takes the first entry as its own path, to delete it on exit.
    const args = buildServerArgs("SERIAL", 0x1234, "3.3.4", {}, "launcher")
    expect(deviceCommand(args)).toContain(
      `CLASSPATH=${SCRCPY_SERVER_PATH_LOCAL}:${SCRCPY_LAUNCHER_PATH_LOCAL}`
    )
  })

  it("starts the server directly by default", () => {
    const args = buildServerArgs("SERIAL", 0x1234, "3.3.4")
    expect(commandLine(args).slice(0, 4)).toEqual([
      "app_process", "/", "com.genymobile.scrcpy.Server", "3.3.4",
    ])
    expect(deviceCommand(args)).toContain(`CLASSPATH=${SCRCPY_SERVER_PATH_LOCAL}`)
  })

  it("refuses an option the device shell would split or unquote", () => {
    for (const bad of ["two words", "it's", 'say "hi"', "back\\slash"]) {
      expect(() =>
        buildServerArgs("SERIAL", 0x1234, "3.3.4", {
          audio: true,
          audioSource: bad as AudioSourceName,
        }, "launcher")
      ).toThrow(/cannot be passed through the launcher/)
    }
  })
})

describe("launcherFailedToStart", () => {
  it("is true when the process died without the server logging anything", () => {
    // What a missing launcher class looks like: app_process aborts silently.
    expect(launcherFailedToStart({ stderr: "Aborted \n", exit: { code: 134, signal: null } }))
      .toBe(true)
    expect(launcherFailedToStart({
      stderr: "[scrcpy-mcp-launcher] SCRCPY_MCP_ARGS is not set\n",
      exit: { code: 1, signal: null },
    })).toBe(true)
  })

  it("is false when the server ran and reported its own failure", () => {
    expect(launcherFailedToStart({
      stderr: "[server] ERROR: The server version (4.1) does not match the client (3.3.4)\n",
      exit: { code: 1, signal: null },
    })).toBe(false)
  })

  it("is false while the server is still running", () => {
    expect(launcherFailedToStart({ stderr: "", exit: null })).toBe(false)
  })
})

describe("server exit diagnostics", () => {
  const samsungAbort =
    "[server] INFO: Device: [samsung] samsung SM-A042M (Android 13)\n" +
    "stack corruption detected (-fstack-protector)\nAborted \n"

  it("reports a server that died after connecting, with its stderr", () => {
    const message = formatServerExitAfterConnect({
      stderr: "[server] ERROR: Encoder error\n",
      exit: { code: 1, signal: null },
    })
    expect(message).toContain("exited (exit code 1) right after the session connected")
    expect(message).toContain("Server stderr:\n[server] ERROR: Encoder error")
    expect(message).not.toContain("scrcpy#7169")
  })

  it("names the Samsung firmware bug when the server aborted on it", () => {
    const exit = { code: 134, signal: null }
    const messages = [
      formatServerExitAfterConnect({ stderr: samsungAbort, exit }),
      formatConnectFailure(27183, 10000, { stderr: samsungAbort, exit }),
    ]
    for (const message of messages) {
      expect(message).toContain("Genymobile/scrcpy#7169")
    }
  })

  it("says why the launcher did not protect a server started directly", () => {
    const message = formatServerExitAfterConnect(
      { stderr: samsungAbort, exit: { code: 134, signal: null } },
      "direct"
    )
    expect(message).toContain("this server was started directly")
    expect(message).toContain("SCRCPY_MCP_LAUNCHER is set to 0")
  })

  it("does not blame the launcher setting when the launcher was used", () => {
    const message = formatConnectFailure(
      27183,
      10000,
      { stderr: samsungAbort, exit: { code: 134, signal: null } },
      "launcher"
    )
    expect(message).toContain("started through scrcpy-mcp's launcher")
    expect(message).not.toContain("SCRCPY_MCP_LAUNCHER")
  })
})

describe("launcherEnabled", () => {
  it("is on unless SCRCPY_MCP_LAUNCHER is 0", () => {
    expect(launcherEnabled({})).toBe(true)
    expect(launcherEnabled({ SCRCPY_MCP_LAUNCHER: "1" })).toBe(true)
    expect(launcherEnabled({ SCRCPY_MCP_LAUNCHER: "0" })).toBe(false)
  })
})

describe("embedded launcher jar", () => {
  it("is a jar holding the launcher's dex", () => {
    const jar = Buffer.from(LAUNCHER_JAR_BASE64, "base64")
    expect(jar.subarray(0, 4)).toEqual(Buffer.from("PK\x03\x04", "latin1"))
    expect(jar.includes("classes.dex")).toBe(true)
  })
})

describe("withLauncherJar", () => {
  it("writes the jar into a private directory of its own, and removes it after", async () => {
    let seen = ""
    await withLauncherJar(async (jarPath) => {
      seen = jarPath
      const dir = path.dirname(jarPath)
      // Not straight into the shared temp directory under a predictable name,
      // where another account could create the file first and swap its bytes.
      expect(dir).not.toBe(os.tmpdir())
      expect(path.dirname(dir)).toBe(os.tmpdir())
      expect(fs.readFileSync(jarPath)).toEqual(Buffer.from(LAUNCHER_JAR_BASE64, "base64"))
      if (process.platform !== "win32") {
        expect(fs.statSync(dir).mode & 0o077).toBe(0)
        expect(fs.statSync(jarPath).mode & 0o077).toBe(0)
      }
    })
    expect(seen).not.toBe("")
    expect(fs.existsSync(path.dirname(seen))).toBe(false)
  })

  it("removes the directory when the push fails too", async () => {
    let seen = ""
    await expect(withLauncherJar(async (jarPath) => {
      seen = jarPath
      throw new Error("adb push failed")
    })).rejects.toThrow("adb push failed")
    expect(fs.existsSync(path.dirname(seen))).toBe(false)
  })

  it("uses a new directory each time", async () => {
    const first = await withLauncherJar(async (jarPath) => jarPath)
    const second = await withLauncherJar(async (jarPath) => jarPath)
    expect(path.dirname(second)).not.toBe(path.dirname(first))
  })
})

describe("serverKillCommand", () => {
  // What the scrcpy processes' command lines look like on the device.
  const directServer = "app_process / com.genymobile.scrcpy.Server 3.3.4 scid=00001234 log_level=verbose"
  const launchedServer = "app_process / ScrcpyMcpLauncher scid=00001234"
  const otherSession = "app_process / ScrcpyMcpLauncher scid=00005678"
  const cleanUp = "app_process / com.genymobile.scrcpy.CleanUp 0 -1 false false -1 -1"

  function pattern(command: string): RegExp {
    const match = command.match(/^pkill -f '(.+)'$/)
    if (!match) throw new Error(`not a pkill -f command: ${command}`)
    return new RegExp(match[1])
  }

  it("matches the session's server however it was started", () => {
    const kill = pattern(serverKillCommand(0x1234))
    expect(kill.test(directServer)).toBe(true)
    expect(kill.test(launchedServer)).toBe(true)
  })

  it("leaves other sessions and scrcpy's cleanup process alone", () => {
    const kill = pattern(serverKillCommand(0x1234))
    expect(kill.test(otherSession)).toBe(false)
    expect(kill.test(cleanUp)).toBe(false)
  })

  it("does not match the shell that runs it", () => {
    const command = serverKillCommand(0x1234)
    expect(pattern(command).test(`/system/bin/sh -c ${command}`)).toBe(false)
  })

  it("uses the same scid the server is started with", () => {
    for (const launch of ["direct", "launcher"] as const) {
      const args = buildServerArgs("SERIAL", 0x7fffffff, "3.3.4", {}, launch)
      const kill = pattern(serverKillCommand(0x7fffffff))
      expect(kill.test(commandLine(args).join(" "))).toBe(true)
    }
  })
})
