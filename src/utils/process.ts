import { ChildProcess } from "child_process"
import { Readable } from "stream"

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
 * Keeps the last maxBytes written to the given streams and returns a getter
 * for them. The streams are drained as they fill, so a chatty child never
 * blocks on a full pipe.
 */
export function outputTail(
  streams: Array<Readable | null | undefined>,
  maxBytes = 4096
): () => string {
  let tail = Buffer.alloc(0)
  for (const stream of streams) {
    stream?.on("data", (chunk: Buffer) => {
      tail = Buffer.concat([tail, chunk])
      if (tail.length > maxBytes) tail = tail.subarray(tail.length - maxBytes)
    })
  }
  return () => tail.toString("utf8").trim()
}
