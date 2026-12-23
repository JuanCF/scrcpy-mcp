import * as path from "path"
import * as fs from "fs"
import { McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"
import { execAdb, execAdbShell, resolveSerial } from "../utils/adb.js"
import { TRANSFER_TIMEOUT } from "../utils/constants.js"
import { hasActiveSession, startAppViaScrcpy } from "../utils/scrcpy.js"
import { apkPackageName } from "../utils/apk.js"

export function isValidPackageName(name: string): boolean {
  return /^(?:[A-Za-z][A-Za-z0-9_]*)(?:\.(?:[A-Za-z][A-Za-z0-9_]*))+$/.test(name)
}

export function isUninstallSuccess(output: string): boolean {
  return !output.startsWith("Failure") && !output.includes("DELETE_FAILED")
}

// Return a successful result whose structured content mirrors the serialized JSON text.
function dataOk<T extends Record<string, unknown>>(structuredContent: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }],
    structuredContent,
  }
}

function toolError(message: string) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify({ error: true, message }) }],
    isError: true as const,
  }
}

// Intent flags for `am start -f`. A launch from the home screen sends NEW_TASK
// with RESET_TASK_IF_NEEDED, which brings an app that is already running back
// as it was. CLEAR_TASK also drops everything in the app's task first, screens
// of other apps included (One UI's Settings keeps its Samsung account page
// there even after a force-stop).
const FLAG_ACTIVITY_NEW_TASK = 0x10000000
const FLAG_ACTIVITY_RESET_TASK_IF_NEEDED = 0x00200000
const FLAG_ACTIVITY_CLEAR_TASK = 0x00008000

const LAUNCHER_CATEGORY = "android.intent.category.LAUNCHER"
const ACTIVITY_CATEGORIES = [
  LAUNCHER_CATEGORY,
  "android.intent.category.INFO",
  "android.intent.category.LEANBACK_LAUNCHER",
]

interface LaunchActivity {
  component: string
  category: string
}

type ActivityLookup =
  | { status: "found"; activity: LaunchActivity }
  | { status: "not-found" }
  | { status: "unavailable"; reason: string }

/**
 * The first activity in `cmd package query-activities --brief` output, as
 * "package/activity"; null when the package has none ("No activities found").
 * Throws on output it does not recognize, as from a device without that
 * command (before Android 7).
 */
export function launcherComponent(output: string): string | null {
  const lines = output.trim().split("\n").map((line) => line.trim())
  if (lines.length === 1 && lines[0] === "No activities found") return null
  if (/^\d+ activities found:$/.test(lines[0])) {
    const component = lines.slice(1).find((line) => /^[\w.]+\/[\w.$]+$/.test(line))
    if (component) return component
  }
  throw new Error(`Unexpected query-activities output: ${output.trim()}`)
}

async function findLaunchActivity(serial: string, packageName: string): Promise<ActivityLookup> {
  for (const category of ACTIVITY_CATEGORIES) {
    let component: string | null
    try {
      component = launcherComponent(await execAdbShell(
        serial,
        "cmd package query-activities --brief -a android.intent.action.MAIN " +
          `-c ${category} ${packageName}`
      ))
    } catch (error) {
      return { status: "unavailable", reason: (error as Error).message }
    }
    if (component) return { status: "found", activity: { component, category } }
  }
  return { status: "not-found" }
}

/**
 * The `am start` command that launches `component` the way the home screen
 * does. The component is single-quoted: launcher activities can be inner
 * classes (YouTube's is ".app.honeycomb.Shell$HomeActivity"), and unquoted the
 * device shell would expand "$HomeActivity" to nothing. launcherComponent()
 * only accepts names without quotes.
 */
export function amStartCommand(
  component: string,
  clearTask: boolean,
  category = LAUNCHER_CATEGORY
): string {
  const flags = FLAG_ACTIVITY_NEW_TASK |
    (clearTask ? FLAG_ACTIVITY_CLEAR_TASK : FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
  return `am start -a android.intent.action.MAIN -c ${category} ` +
    `-f 0x${flags.toString(16)} -n '${component}'`
}

/**
 * The error lines of `am start` output, joined; null when there are none. am
 * exits 0 even when the launch fails, and writes "Error: ..." lines to stderr,
 * while lines starting "Warning:" (task brought to the front) are no failure.
 */
export function amStartError(stdout: string, stderr: string): string | null {
  const errors = `${stdout}\n${stderr}`
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("Error"))
  return errors.length > 0 ? errors.join(" ") : null
}

/**
 * Launch through monkey, for devices without `cmd package query-activities`.
 * Monkey turns auto-rotate on and leaves it on, so the setting is put back.
 */
async function startAppViaMonkey(serial: string, packageName: string): Promise<void> {
  const autoRotate =
    (await execAdbShell(serial, "settings get system accelerometer_rotation")).trim()
  try {
    await execAdbShell(serial, `monkey -p ${packageName} -c android.intent.category.LAUNCHER 1`)
  } finally {
    if (autoRotate === "0" || autoRotate === "1") {
      await execAdbShell(serial, `settings put system accelerometer_rotation ${autoRotate}`)
    }
  }
}

/**
 * Launch through `am start`, reusing the handler's activity lookup. Monkey,
 * used before, turned auto-rotate on as a side effect, and neither it nor
 * scrcpy's START_APP can clear the app's task.
 */
async function startAppViaAdb(
  serial: string,
  packageName: string,
  clearTask: boolean,
  lookup: Exclude<ActivityLookup, { status: "not-found" }>
): Promise<void> {
  if (lookup.status === "unavailable") {
    console.error("[app_start] Launching through monkey")
    await startAppViaMonkey(serial, packageName)
    return
  }

  const { component, category } = lookup.activity
  const { stdout, stderr } = await execAdb([
    "-s", serial, "shell", amStartCommand(component, clearTask, category),
  ])
  const failure = amStartError(stdout, stderr)
  if (failure) throw new Error(`am start failed for ${component}: ${failure}`)
}

export function registerAppTools(server: McpServer): void {
  server.registerTool(
    "app_start",
    {
      description: "Launch an app on the device. Uses scrcpy START_APP when a session is active for faster launch, falls back to ADB `am start`. An app already running comes back as it was left; prefix the package with + to force-stop it and start it in a fresh task instead.",
      inputSchema: {
        packageName: z.string().describe("Package name to launch (e.g., 'com.example.app'). Prefix with '+' to force-stop the app and clear its task first, so it opens on its start screen (e.g., '+com.example.app')"),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: {
        success: z.boolean().describe("Whether the app was launched"),
        message: z.string().describe("Human-readable description of the result"),
        source: z.string().optional().describe("Mechanism used to launch the app (scrcpy or adb)"),
      },
      annotations: {
        title: "Launch App",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ packageName, serial }) => {
      try {
        const s = await resolveSerial(serial)

        // Check if force-stop is requested (starts with +)
        const forceStop = packageName.startsWith("+")
        const actualPackageName = forceStop ? packageName.slice(1) : packageName

        if (!actualPackageName) {
          return toolError("Package name is required")
        }

        if (!isValidPackageName(actualPackageName)) {
          return toolError(`Invalid package name: ${actualPackageName}`)
        }

        const lookup = await findLaunchActivity(s, actualPackageName)
        if (lookup.status === "not-found") {
          return toolError(
            `No launchable activity found for ${actualPackageName}. ` +
              "Use app_list to find the correct package name."
          )
        }
        if (lookup.status === "unavailable") {
          console.error(
            `[app_start] Could not check ${actualPackageName} for a launchable activity, ` +
              `launching anyway: ${lookup.reason}`
          )
        }

        if (forceStop) {
          try {
            await execAdbShell(s, `am force-stop ${actualPackageName}`)
            console.error(`[app_start] Force-stopped ${actualPackageName}`)
          } catch {
            // Ignore force-stop errors (app may not be running)
          }
        }

        // scrcpy's START_APP cannot clear the task, so a + launch always goes
        // through ADB.
        if (hasActiveSession(s) && !forceStop) {
          try {
            await startAppViaScrcpy(s, actualPackageName)
            return dataOk({
              success: true,
              message: `App started: ${actualPackageName}`,
              source: "scrcpy",
            })
          } catch (error) {
            const err = error as Error
            console.error(`[app_start] scrcpy failed, falling back to ADB: ${err.message}`)
          }
        }

        await startAppViaAdb(s, actualPackageName, forceStop, lookup)

        return dataOk({
          success: true,
          message: forceStop
            ? `App force-stopped and started: ${actualPackageName}`
            : `App started: ${actualPackageName}`,
          source: "adb",
        })
      } catch (error) {
        const err = error as Error
        return toolError(err.message)
      }
    }
  )

  server.registerTool(
    "app_stop",
    {
      description: "Force-stop an app on the device.",
      inputSchema: {
        packageName: z.string().describe("Package name to force-stop (e.g., 'com.example.app')"),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: {
        success: z.boolean().describe("Whether the app was force-stopped"),
        message: z.string().describe("Human-readable description of the result"),
      },
      annotations: {
        title: "Force-Stop App",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ packageName, serial }) => {
      try {
        const s = await resolveSerial(serial)
        if (!isValidPackageName(packageName)) {
          return toolError(`Invalid package name: ${packageName}`)
        }
        await execAdbShell(s, `am force-stop ${packageName}`)
        return dataOk({ success: true, message: `App stopped: ${packageName}` })
      } catch (error) {
        const err = error as Error
        return toolError(err.message)
      }
    }
  )

  server.registerTool(
    "app_install",
    {
      description: "Install an APK file on the device from the host machine. Returns the package name the APK declares, for app_start and the other app tools.",
      inputSchema: {
        apkPath: z.string().describe("Absolute path to the APK file on the host machine"),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: {
        success: z.boolean().describe("Whether the APK installed successfully"),
        message: z.string().describe("Install result or error output from adb"),
        packageName: z.string().optional().describe("Package name the APK declares, when it could be read"),
      },
      annotations: {
        title: "Install APK",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ apkPath, serial }) => {
      try {
        if (path.extname(apkPath).toLowerCase() !== ".apk") {
          return toolError("Invalid apkPath: invalid extension, must be a .apk file")
        }
        if (!path.isAbsolute(apkPath)) {
          return toolError("Invalid apkPath: must be an absolute path")
        }
        if (!fs.existsSync(apkPath)) {
          return toolError("Invalid apkPath: file does not exist")
        }
        const s = await resolveSerial(serial)
        const { stdout, stderr } = await execAdb(["-s", s, "install", "-r", apkPath], TRANSFER_TIMEOUT)
        const output = (stdout + stderr).trim()
        const success = output.includes("Success")
        if (!success) return dataOk({ success, message: output })
        // Read from the APK on the host, so the agent need not find it some
        // other way before it can start the app.
        const packageName = await apkPackageName(apkPath).catch((error) => {
          console.error(`[app_install] Could not read the package name of ${apkPath}: ${(error as Error).message}`)
          return null
        })
        return dataOk({
          success,
          message: packageName
            ? `APK installed: ${apkPath} (package ${packageName})`
            : `APK installed: ${apkPath}`,
          ...(packageName ? { packageName } : {}),
        })
      } catch (error) {
        const err = error as Error
        return toolError(err.message)
      }
    }
  )

  server.registerTool(
    "app_uninstall",
    {
      description: "Uninstall an app from the device.",
      inputSchema: {
        packageName: z.string().describe("Package name to uninstall (e.g., 'com.example.app')"),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: {
        success: z.boolean().describe("Whether the app was uninstalled"),
        message: z.string().describe("Uninstall result or error output from adb"),
      },
      annotations: {
        title: "Uninstall App",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ packageName, serial }) => {
      try {
        if (!isValidPackageName(packageName)) {
          return toolError(`Invalid package name: ${packageName}`)
        }
        const s = await resolveSerial(serial)
        const { stdout, stderr } = await execAdb(["-s", s, "uninstall", packageName])
        const output = (stdout + stderr).trim()
        const success = isUninstallSuccess(output)
        return dataOk({
          success,
          message: success ? (output || `App uninstalled: ${packageName}`) : output,
        })
      } catch (error) {
        const err = error as Error
        return toolError(err.message)
      }
    }
  )

  server.registerTool(
    "app_list",
    {
      description: "List installed packages on the device. Optionally filter by name or restrict to system/third-party apps.",
      inputSchema: {
        filter: z.string().optional().describe("Filter packages by name (partial match, case-insensitive)"),
        system: z.boolean().optional().describe("true = system apps only, false = third-party only, omit = all"),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: {
        count: z.number().int().describe("Number of packages returned"),
        packages: z.array(z.string()).describe("Installed package names"),
      },
      annotations: {
        title: "List Installed Apps",
        readOnlyHint: true,
        openWorldHint: true,
      },
    },
    async ({ filter, system, serial }) => {
      try {
        const s = await resolveSerial(serial)
        const args = ["pm", "list", "packages"]
        if (system === true) {
          args.push("-s")
        } else if (system === false) {
          args.push("-3")
        }
        const output = await execAdbShell(s, args.join(" "))
        let packages = output
          .split("\n")
          .map((line) => line.replace(/^package:/, "").trim())
          .filter(Boolean)
        if (filter) {
          const lowerFilter = filter.toLowerCase()
          packages = packages.filter((p) => p.toLowerCase().includes(lowerFilter))
        }
        return dataOk({ count: packages.length, packages })
      } catch (error) {
        const err = error as Error
        return toolError(err.message)
      }
    }
  )

  server.registerTool(
    "app_current",
    {
      description: "Get the currently foregrounded app package name and activity.",
      inputSchema: {
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: {
        packageName: z.string().describe("Package name of the foreground app"),
        activity: z.string().nullable().describe("Foreground activity name, if resolvable"),
      },
      annotations: {
        title: "Current Foreground App",
        readOnlyHint: true,
        openWorldHint: true,
      },
    },
    async ({ serial }) => {
      try {
        const s = await resolveSerial(serial)
        const output = await execAdbShell(s, "dumpsys activity activities")
        // Format: mResumedActivity: ActivityRecord{xxxx u0 com.pkg/.Activity t1}
        const match = output.match(
          /m?ResumedActivity\s*[:=]\s*ActivityRecord\{[^}]+\s+u\d+\s+([^\s/}]+)(\/[^\s}]+)?/i
        )
        if (!match) {
          return toolError("Could not determine current activity")
        }
        const packageName = match[1]
        const activity = match[2] ? match[2].replace(/^\/+/, "") : null
        return dataOk({ packageName, activity })
      } catch (error) {
        const err = error as Error
        return toolError(err.message)
      }
    }
  )
}
