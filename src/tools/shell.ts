import { McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"
import { AdbError, execAdb, resolveSerial, shellQuote } from "../utils/adb.js"
import { DEFAULT_TIMEOUT, TRANSFER_TIMEOUT } from "../utils/constants.js"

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

const DEFAULT_TIMEOUT_S = DEFAULT_TIMEOUT / 1000
const MAX_TIMEOUT_S = TRANSFER_TIMEOUT / 1000

const EXIT_MARKER = "__scrcpy_mcp_exit_status="
const EXIT_TERMINATOR = ";__scrcpy_mcp_exit_status_end"
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const EXIT_RECORD = new RegExp(
  `\\n${escapeRegExp(EXIT_MARKER)}([0-9]+)${escapeRegExp(EXIT_TERMINATOR)}`,
  "g"
)

/**
 * The command as sent to the device: a child shell runs the safely quoted
 * command, then the outer shell prints its exit status. Even a command syntax
 * error is contained by the child shell, so the status record still arrives.
 * The remote shell itself exits 0; only a failure of adb itself is a tool error.
 */
export function withExitStatus(command: string): string {
  return `sh -c ${shellQuote(command)}\nprintf '\\n${EXIT_MARKER}%s${EXIT_TERMINATOR}' "$?"`
}

/** Remove only the framed status record, preserving command output on both sides of it. */
export function splitExitStatus(stdout: string): { output: string; exitCode: number | null } {
  const record = [...stdout.matchAll(EXIT_RECORD)].at(-1)
  if (!record) return { output: stdout.trim(), exitCode: null }

  const output = stdout.slice(0, record.index) + stdout.slice(record.index + record[0].length)
  return { output: output.trim(), exitCode: Number.parseInt(record[1], 10) }
}

export function registerShellTools(server: McpServer): void {
  server.registerTool(
    "shell_exec",
    {
      description:
        "Execute an arbitrary ADB shell command on the device and return the output. " +
        "Use this for any device operation not covered by other tools. " +
        "Long output is cut to its last maxOutputChars characters; filter it on the device " +
        "(grep, tail -n) rather than reading it all. A command that exits non-zero still returns " +
        "its output, after an [exit status N] line. A command still running after `timeout` seconds " +
        `(default ${DEFAULT_TIMEOUT_S}) returns its output so far, after a [timed out ...] line, ` +
        "and may go on running on the device.",
      inputSchema: {
        command: z.string().describe("Shell command to execute on the device"),
        maxOutputChars: z.number().int().nonnegative().optional().default(DEFAULT_MAX_OUTPUT_CHARS).describe("Keep at most this many characters of output, from the end (default 8000, about 2000 tokens; 0 for no limit)"),
        timeout: z.number().int().min(1).max(MAX_TIMEOUT_S).optional().default(DEFAULT_TIMEOUT_S).describe(`Time limit in seconds (default ${DEFAULT_TIMEOUT_S}, at most ${MAX_TIMEOUT_S}). The MCP client's own limit on tool calls also applies and may be shorter`),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: {
        output: z.string().describe("Combined stdout/stderr text from the command"),
        exitCode: z.number().int().nullable().describe("The command's exit status (null if it timed out or could not be read)"),
        timedOut: z.boolean().describe("Whether the command was still running at its time limit, so the output may be incomplete"),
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
    async ({ command, maxOutputChars, timeout, serial }) => {
      try {
        const s = await resolveSerial(serial)
        const { stdout, stderr, timedOut } = await execAdb(
          ["-s", s, "shell", withExitStatus(command)], timeout * 1000
        ).then(
          (result) => ({ ...result, timedOut: false }),
          (error: unknown) => {
            if (error instanceof AdbError && error.timedOut) return error
            throw error
          }
        )
        const { output, exitCode } = splitExitStatus(stdout)
        const combined = [output, stderr.trim()].filter(Boolean).join("\n")
        const { text, truncated } = limitOutput(combined, maxOutputChars)
        const notice = timedOut
          ? `[timed out after ${timeout} s; the command may still be running on the device]\n`
          : exitCode ? `[exit status ${exitCode}]\n` : ""
        return {
          content: [{ type: "text", text: notice + text }],
          structuredContent: {
            output: text,
            exitCode: timedOut ? null : exitCode,
            timedOut,
            truncated,
          },
        }
      } catch (error) {
        // Only adb itself fails here (device gone, offline): the
        // command's own failures come back as an exit status. adb's message
        // says more than the wrapped command line execAdb would repeat.
        const reported = error instanceof AdbError ? error.stderr.trim() : ""
        const reason = reported || (error as Error).message
        return {
          content: [{
            type: "text",
            text: JSON.stringify({ error: true, message: `Could not run "${command}" on the device: ${reason}` }),
          }],
          isError: true as const,
        }
      }
    }
  )
}
