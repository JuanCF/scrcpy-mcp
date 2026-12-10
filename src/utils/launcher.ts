import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import { execAdb } from "./adb.js"
import { SCRCPY_LAUNCHER_PATH_LOCAL } from "./constants.js"
import { LAUNCHER_JAR_BASE64 } from "./launcher-jar.js"

/**
 * Some Samsung firmwares abort the scrcpy server when its command line is long:
 * the media framework copies /proc/self/cmdline into a fixed-size buffer while
 * configuring the video encoder (Genymobile/scrcpy#7169). The launcher keeps
 * the command line short by passing the server options in an environment
 * variable. It is used on every device, because the limit differs between
 * models and the crash only shows once the server is already running.
 *
 * SCRCPY_MCP_LAUNCHER=0 starts the server directly instead, to rule the
 * launcher out when debugging.
 */
export function launcherEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SCRCPY_MCP_LAUNCHER !== "0"
}

/**
 * Writes the embedded jar to a file for adb push and hands its path to use,
 * then removes it.
 *
 * The file goes in a directory of its own made with mkdtemp, which only this
 * user can open: in a shared temp directory under a predictable name, another
 * account could create the file first and swap its bytes later, and the device
 * would run their jar. It is removed as soon as use settles, so nothing is left
 * behind however the MCP server ends. Exported for tests.
 */
export async function withLauncherJar<T>(use: (jarPath: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scrcpy-mcp-launcher-"))
  try {
    const jarPath = path.join(dir, "scrcpy-mcp-launcher.jar")
    fs.writeFileSync(jarPath, Buffer.from(LAUNCHER_JAR_BASE64, "base64"), { mode: 0o600, flag: "wx" })
    return await use(jarPath)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Pushes the launcher to the device. Returns false (and logs why) if it could
 * not, so the caller can start the server directly as before.
 */
export async function pushLauncher(serial: string): Promise<boolean> {
  try {
    await withLauncherJar((jarPath) =>
      execAdb(["-s", serial, "push", jarPath, SCRCPY_LAUNCHER_PATH_LOCAL], 30000)
    )
    return true
  } catch (err) {
    console.error(
      `[scrcpy] Could not push the launcher to ${serial}, starting the server directly:`,
      (err as Error).message
    )
    return false
  }
}
