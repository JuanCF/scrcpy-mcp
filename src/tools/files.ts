import * as nodePath from "path"
import * as fs from "fs"
import { McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"
import { AdbError, execAdb, resolveSerial } from "../utils/adb.js"
import { TRANSFER_TIMEOUT } from "../utils/constants.js"

export interface FileEntry {
  name: string
  permissions: string
  owner: string
  group: string
  size: number
  date: string
  isDirectory: boolean
}

export function parseLsOutput(output: string): FileEntry[] {
  const entries: FileEntry[] = []
  for (const line of output.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("total ")) continue

    // Matches: permissions links owner group size YYYY-MM-DD HH:MM name
    // Handles optional SELinux suffix (. or +) on permissions field
    const match = trimmed.match(
      /^([dlbcsp-][rwxst-]{9}[+.]?)\s+\d+\s+(\S+)\s+(\S+)\s+(\d+(?:,\s*\d+)?)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+(.+)$/
    )
    if (!match) continue

    const [, permissions, owner, group, sizeStr, date, namePart] = match
    // Strip symlink target (e.g. "link -> /path/to/target")
    const name = namePart.split(" -> ")[0].trim()

    entries.push({
      name,
      permissions,
      owner,
      group,
      size: sizeStr.includes(",") ? 0 : parseInt(sizeStr, 10),
      date,
      isDirectory: permissions.startsWith("d"),
    })
  }
  return entries
}

/** Names of the entries ls shows with ? in every field, for lack of permission. */
function parseRefusedNames(output: string): string[] {
  return output.split("\n").flatMap((line) => {
    const match = line.trim().match(/^[?dlbcsp-]\?{9}[+.]?(?:\s+\?){5}\s+(.+)$/)
    return match ? [match[1].replace(/ -> \?$/, "")] : []
  })
}

const MAX_WARNING_ITEMS = 10

function listingWarning(refusedNames: string[], messages: string[]): string | undefined {
  const problems = [...refusedNames.map((name) => `${name}: could not be read`), ...messages]
  if (problems.length === 0) return undefined
  const shown = problems.slice(0, MAX_WARNING_ITEMS)
  const which = problems.length > shown.length ? ` (first ${shown.length} shown)` : ""
  return `The listing is incomplete: ${problems.length} ` +
    `problem${problems.length === 1 ? "" : "s"}${which}:\n${shown.join("\n")}`
}

interface Listing {
  entries: FileEntry[]
  warning?: string
}

/**
 * The listing ls printed although it failed for some entries. Null if it
 * printed none, or if it is not such a failure: without an exit status adb was
 * stopped midway, and a line on stderr that is not from ls comes from adb,
 * whose connection was lost.
 */
function partialListing(error: unknown): Listing | null {
  if (!(error instanceof AdbError) || error.exitCode === null) return null
  const messages = error.stderr.split("\n").map((line) => line.trim()).filter(Boolean)
  if (messages.length === 0 || !messages.every((line) => line.startsWith("ls: "))) return null
  const entries = parseLsOutput(error.stdout)
  const refusedNames = parseRefusedNames(error.stdout)
  if (entries.length === 0 && refusedNames.length === 0) return null
  return { entries, warning: listingWarning(refusedNames, messages) }
}

export function registerFileTools(server: McpServer): void {
  server.registerTool(
    "file_push",
    {
      description: "Push a file from the host machine to the device.",
      inputSchema: {
        localPath: z.string().describe("Absolute path to the file on the host machine"),
        remotePath: z.string().describe("Destination path on the device (e.g., /sdcard/myfile.txt)"),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: {
        success: z.boolean().describe("Whether the file was pushed"),
        message: z.string().describe("adb push result or a confirmation message"),
      },
      annotations: {
        title: "Push File to Device",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ localPath, remotePath, serial }) => {
      try {
        if (!nodePath.isAbsolute(localPath)) {
          return {
            content: [{
              type: "text",
              text: JSON.stringify({ error: true, message: "localPath must be an absolute path" }),
            }],
            isError: true as const,
          }
        }
        if (!fs.existsSync(localPath)) {
          return {
            content: [{
              type: "text",
              text: JSON.stringify({ error: true, message: `File not found: ${localPath}` }),
            }],
            isError: true as const,
          }
        }
        const s = await resolveSerial(serial)
        const { stdout, stderr } = await execAdb(["-s", s, "push", localPath, remotePath], TRANSFER_TIMEOUT)
        const output = (stdout + stderr).trim()
        const message = output || `Pushed ${localPath} to ${remotePath}`
        return {
          content: [{ type: "text", text: JSON.stringify({ success: true, message }) }],
          structuredContent: { success: true, message },
        }
      } catch (error) {
        const err = error as Error
        return {
          content: [{
            type: "text",
            text: JSON.stringify({ error: true, message: err.message }),
          }],
          isError: true as const,
        }
      }
    }
  )

  server.registerTool(
    "file_pull",
    {
      description: "Pull a file from the device to the host machine.",
      inputSchema: {
        remotePath: z.string().describe("Path to the file on the device (e.g., /sdcard/myfile.txt)"),
        localPath: z.string().describe("Destination absolute path on the host machine"),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: {
        success: z.boolean().describe("Whether the file was pulled"),
        message: z.string().describe("adb pull result or a confirmation message"),
      },
      annotations: {
        title: "Pull File from Device",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ remotePath, localPath, serial }) => {
      try {
        if (!nodePath.isAbsolute(localPath)) {
          return {
            content: [{
              type: "text",
              text: JSON.stringify({ error: true, message: "localPath must be an absolute path" }),
            }],
            isError: true as const,
          }
        }
        const s = await resolveSerial(serial)
        const { stdout, stderr } = await execAdb(["-s", s, "pull", remotePath, localPath], TRANSFER_TIMEOUT)
        const output = (stdout + stderr).trim()
        const message = output || `Pulled ${remotePath} to ${localPath}`
        return {
          content: [{ type: "text", text: JSON.stringify({ success: true, message }) }],
          structuredContent: { success: true, message },
        }
      } catch (error) {
        const err = error as Error
        return {
          content: [{
            type: "text",
            text: JSON.stringify({ error: true, message: err.message }),
          }],
          isError: true as const,
        }
      }
    }
  )

  server.registerTool(
    "file_list",
    {
      description: "List directory contents on the device. If some entries cannot be read, returns the others with a `warning` that says how many problems there were and gives the refused names and the device's messages (at most 10 in all).",
      inputSchema: {
        path: z.string().describe("Absolute path to the directory on the device (e.g., /sdcard/)"),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: {
        path: z.string().describe("The directory that was listed"),
        count: z.number().int().describe("Number of entries returned"),
        entries: z.array(
          z.object({
            name: z.string().describe("Entry name"),
            permissions: z.string().describe("Permission string (e.g. -rw-r--r--)"),
            owner: z.string().describe("Owner user"),
            group: z.string().describe("Owner group"),
            size: z.number().describe("Size in bytes (0 for special files)"),
            date: z.string().describe("Modification date/time"),
            isDirectory: z.boolean().describe("Whether the entry is a directory"),
          })
        ).describe("Directory entries"),
        warning: z.string().optional().describe("Present when some entries could not be read: how many problems there were, and the refused names and the device's messages, at most 10 in all"),
      },
      annotations: {
        title: "List Directory",
        readOnlyHint: true,
        openWorldHint: true,
      },
    },
    async ({ path: devicePath, serial }) => {
      try {
        const s = await resolveSerial(serial)
        const safePath = devicePath.replace(/'/g, "'\\''")
        // -H dereferences only the operand, so a symlinked directory such as
        // /sdcard (-> /storage/self/primary) lists its target's contents rather
        // than the link itself. Do NOT use -L: it dereferences every entry too,
        // and ls leaves out a dangling symlink, with an error, instead of
        // listing it. For an entry it cannot read, ls either does the same and
        // exits 1, or shows it with ? in every field and may exit 0.
        const { entries, warning } = await execAdb(["-s", s, "shell", `ls -laH '${safePath}'`]).then(
          ({ stdout }): Listing => ({
            entries: parseLsOutput(stdout),
            warning: listingWarning(parseRefusedNames(stdout), []),
          }),
          (error: unknown): Listing => {
            const partial = partialListing(error)
            if (partial) return partial
            throw error
          }
        )
        const structured = {
          path: devicePath,
          count: entries.length,
          entries,
          ...(warning ? { warning } : {}),
        }
        return {
          content: [{ type: "text", text: JSON.stringify(structured) }],
          structuredContent: structured,
        }
      } catch (error) {
        const err = error as Error
        return {
          content: [{
            type: "text",
            text: JSON.stringify({ error: true, message: err.message }),
          }],
          isError: true as const,
        }
      }
    }
  )
}
