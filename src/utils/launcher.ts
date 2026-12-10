import { createHash } from "crypto"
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

let hostJarPath: string | null = null

// adb push needs a file, so the embedded jar is written once per content to the
// host's temp directory. The content hash in the name keeps a stale copy from
// an older scrcpy-mcp from being pushed.
function writeHostJar(): string {
  if (hostJarPath && fs.existsSync(hostJarPath)) return hostJarPath

  const jar = Buffer.from(LAUNCHER_JAR_BASE64, "base64")
  const hash = createHash("sha256").update(jar).digest("hex").slice(0, 12)
  const target = path.join(os.tmpdir(), `scrcpy-mcp-launcher-${hash}.jar`)
  const existing = fs.existsSync(target) ? fs.readFileSync(target) : null
  if (!existing || !existing.equals(jar)) {
    const partial = `${target}.${process.pid}.tmp`
    fs.writeFileSync(partial, jar)
    fs.renameSync(partial, target)
  }
  hostJarPath = target
  return target
}

/**
 * Pushes the launcher to the device. Returns false (and logs why) if it could
 * not, so the caller can start the server directly as before.
 */
export async function pushLauncher(serial: string): Promise<boolean> {
  try {
    await execAdb(["-s", serial, "push", writeHostJar(), SCRCPY_LAUNCHER_PATH_LOCAL], 30000)
    return true
  } catch (err) {
    console.error(
      `[scrcpy] Could not push the launcher to ${serial}, starting the server directly:`,
      (err as Error).message
    )
    return false
  }
}
