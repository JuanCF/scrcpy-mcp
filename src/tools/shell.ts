import { McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"
import { execAdbShell, resolveSerial } from "../utils/adb.js"

// About 2,000 tokens: a screenful of logcat, well short of the 9,000-token
// `logcat -d` an agent pulled into its context in one call.
export const DEFAULT_MAX_OUTPUT_CHARS = 8000

/**
 * The end of `output` within `maxChars` (0: no limit), cut at a line break,
 * after a note saying how much was left out. The end is kept because that is
 * where logcat and most long-running commands put the newest lines.
 */
export function limitOutput(
  output: string,
  maxChars: number
): { text: string; truncated: boolean } {
  if (maxChars <= 0 || output.length <= maxChars) return { text: output, truncated: false }
  let tail = output.slice(-maxChars)
  const lineBreak = tail.indexOf("\n")
  if (lineBreak >= 0 && lineBreak < tail.length - 1) tail = tail.slice(lineBreak + 1)
  const note = `[output truncated: last ${tail.length} of ${output.length} characters shown. ` +
    "Narrow the command (grep, tail -n, head -n) or raise maxOutputChars.]"
  return { text: `${note}\n${tail}`, truncated: true }
}

export function registerShellTools(server: McpServer): void {
  server.registerTool(
    "shell_exec",
    {
      description:
        "Execute an arbitrary ADB shell command on the device and return the output. " +
        "Use this for any device operation not covered by other tools. " +
        "Long output is cut to its last maxOutputChars characters; filter it on the device " +
        "(grep, tail -n) rather than reading it all.",
      inputSchema: {
        command: z.string().describe("Shell command to execute on the device"),
        maxOutputChars: z.number().int().nonnegative().optional().default(DEFAULT_MAX_OUTPUT_CHARS).describe("Keep at most this many characters of output, from the end (default 8000, about 2000 tokens; 0 for no limit)"),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: {
        output: z.string().describe("Combined stdout/stderr text from the command"),
        truncated: z.boolean().describe("Whether the output was cut to maxOutputChars"),
      },
      annotations: {
        title: "ADB Shell Command",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ command, maxOutputChars, serial }) => {
      try {
        const s = await resolveSerial(serial)
        const { text, truncated } = limitOutput(await execAdbShell(s, command), maxOutputChars)
        return {
          content: [{ type: "text", text }],
          structuredContent: { output: text, truncated },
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
