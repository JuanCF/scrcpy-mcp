import { ChildProcess } from "child_process"
import { Readable } from "stream"
import { StringDecoder } from "string_decoder"

export interface ProcessExit {
  code: number | null
  signal: NodeJS.Signals | null
}

/**
 * Waits up to graceMs for a freshly spawned process to exit, and returns how
 * it exited, or null if it is still running. A tool that reports success as
 * soon as its child spawns would otherwise report a child that failed on its
 * first instructions (bad arguments, no display, a denied device call) as
 * working.
 */
export function earlyExit(proc: ChildProcess, graceMs: number): Promise<ProcessExit | null> {
  if (proc.exitCode !== null || proc.signalCode !== null) {
    return Promise.resolve({ code: proc.exitCode, signal: proc.signalCode })
  }
  return new Promise((resolve) => {
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer)
      resolve({ code, signal })
    }
    const timer = setTimeout(() => {
      proc.removeListener("exit", onExit)
      resolve(null)
    }, graceMs)
    proc.once("exit", onExit)
  })
}

export function describeExit(exit: ProcessExit): string {
  return exit.signal ? `signal ${exit.signal}` : `exit code ${exit.code}`
}

/**
 * Keeps the last maxChars of text written to the given streams and returns a
 * getter for it. Each stream has its own UTF-8 decoder, so a character split
 * across two chunks of one stream survives even when the other stream writes
 * in between. The streams are drained as they fill, so a chatty child never
 * blocks on a full pipe.
 */
export function outputTail(
  streams: Array<Readable | null | undefined>,
  maxChars = 4096
): () => string {
  let tail = ""
  const append = (text: string) => {
    if (!text) return
    tail += text
    if (tail.length > maxChars) {
      tail = tail.slice(tail.length - maxChars)
      // Do not start on the second half of a surrogate pair.
      if (/^[\uDC00-\uDFFF]/.test(tail)) tail = tail.slice(1)
    }
  }
  for (const stream of streams) {
    if (!stream) continue
    const decoder = new StringDecoder("utf8")
    stream.on("data", (chunk: Buffer) => append(decoder.write(chunk)))
    stream.on("end", () => append(decoder.end()))
  }
  return () => tail.trim()
}
