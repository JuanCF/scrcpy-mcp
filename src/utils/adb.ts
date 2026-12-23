import { execFile } from "child_process"
import { promisify } from "util"
import { ADB_PATH, DEFAULT_TIMEOUT } from "./constants.js"

const execFileAsync = promisify(execFile)

export interface ExecResult {
  stdout: string;
  stderr: string;
}

/** An adb command that failed, with what it had printed until then. */
export class AdbError extends Error {
  readonly stdout: string;
  readonly stderr: string;
  /** Whether it was stopped for reaching its time limit. */
  readonly timedOut: boolean;
  /** adb's exit status, or null if it did not start or was stopped before it could exit. */
  readonly exitCode: number | null;

  constructor(
    message: string,
    { stdout, stderr, timedOut, exitCode, cause }: ExecResult & {
      timedOut: boolean;
      exitCode: number | null;
      cause?: unknown;
    }
  ) {
    super(message, { cause });
    this.name = "AdbError";
    this.stdout = stdout;
    this.stderr = stderr;
    this.timedOut = timedOut;
    this.exitCode = exitCode;
  }
}

export interface DeviceInfo {
  serial: string;
  state: "device" | "unauthorized" | "offline" | string;
  model?: string;
  product?: string;
  transportId?: string;
}

export async function execAdb(
  args: string[],
  timeout: number = DEFAULT_TIMEOUT
): Promise<ExecResult> {
  try {
    const { stdout, stderr } = await execFileAsync(ADB_PATH, args, {
      timeout,
      maxBuffer: 50 * 1024 * 1024,
    });
    return { stdout: stdout.toString(), stderr: stderr.toString() };
  } catch (error: unknown) {
    const err = error as {
      stderr?: string;
      stdout?: string;
      message?: string;
      killed?: boolean;
      code?: number | string | null;
    };
    const stdout = err.stdout ?? "";
    const stderr = err.stderr ?? "";
    const timedOut = err.killed === true && err.code === null;
    const exitCode = typeof err.code === "number" ? err.code : null;
    const reason = timedOut
      ? [`timed out after ${timeout / 1000} s`, stderr].filter(Boolean).join("\n")
      : stderr || err.message || String(error);
    throw new AdbError(
      `ADB command failed: ${ADB_PATH} ${args.join(" ")}\n${reason}`,
      { stdout, stderr, timedOut, exitCode, cause: error }
    );
  }
}

/**
 * Wait out a restart of adbd on the device, as `adb tcpip` and `adb usb` start
 * one: first for the device to drop off, then for it to come back. Waiting only
 * for it to be there can return before the restart begins. Throws if it does
 * not come back within returnTimeoutMs.
 */
export async function waitForAdbdRestart(
  serial: string,
  dropTimeoutMs: number = 5000,
  returnTimeoutMs: number = 20000
): Promise<void> {
  const dropDeadline = Date.now() + dropTimeoutMs;
  while (Date.now() < dropDeadline) {
    try {
      await execAdb(["-s", serial, "get-state"], 2000);
    } catch {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  await execAdb(["-s", serial, "wait-for-device"], returnTimeoutMs);
}

export async function execAdbRaw(
  args: string[],
  timeout: number = DEFAULT_TIMEOUT
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const proc = execFile(ADB_PATH, args, {
      timeout,
      maxBuffer: 50 * 1024 * 1024,
      encoding: "buffer",
    });

    proc.stdout?.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });

    proc.on("close", (code) => {
      if (code === 0) {
        resolve(Buffer.concat(chunks));
      } else {
        reject(new Error(`ADB command exited with code ${code}`));
      }
    });

    proc.on("error", (err) => {
      reject(err);
    });
  });
}

export async function execAdbShell(
  serial: string,
  command: string,
  timeout?: number
): Promise<string> {
  const { stdout } = await execAdb(["-s", serial, "shell", command], timeout);
  return stdout.trim();
}

/**
 * Parse the output of `adb devices -l` into structured device info.
 *
 * Exported separately from getDevices() so the parsing can be tested against
 * real-world output without spawning adb.
 *
 * Carriage returns are stripped first. On Windows, adb emits CRLF line endings
 * and can also place a stray CR *inside* a device line. That matters because
 * JavaScript's `.` does not match a carriage return (the dot excludes LF, CR,
 * LS and PS), so `(.*)$` stops dead at the CR and the anchored `$` then fails.
 * Device lines silently failed to match and the caller reported
 * "No Android devices connected" despite a connected, authorized device.
 */
export function parseDeviceList(stdout: string): DeviceInfo[] {
  const lines = stdout.replace(/\r/g, "").trim().split("\n").slice(1);

  const devices: DeviceInfo[] = [];

  for (const line of lines) {
    if (!line.trim()) continue;

    const match = line.match(
      /^(\S+)\s+(no permissions|\S+)(?:\s+(.*))?$/
    );

    if (match) {
      const serial = match[1];
      const state = match[2];
      const info = match[3] || "";

      const modelMatch = info.match(/model:(\S+)/);
      const productMatch = info.match(/product:(\S+)/);
      const transportIdMatch = info.match(/transport_id:(\d+)/);

      devices.push({
        serial,
        state,
        model: modelMatch?.[1],
        product: productMatch?.[1],
        transportId: transportIdMatch?.[1],
      });
    }
  }

  return devices;
}

export async function getDevices(): Promise<DeviceInfo[]> {
  const { stdout } = await execAdb(["devices", "-l"]);
  return parseDeviceList(stdout);
}

export async function resolveSerial(serial?: string): Promise<string> {
  if (serial) {
    return serial;
  }

  const envSerial = process.env.ANDROID_SERIAL;
  if (envSerial) {
    return envSerial;
  }

  const devices = await getDevices();

  if (devices.length === 0) {
    throw new Error("No Android devices connected");
  }

  const authorizedDevices = devices.filter((d) => d.state === "device");

  if (authorizedDevices.length === 0) {
    const unauthorized = devices.find((d) => d.state === "unauthorized");
    if (unauthorized) {
      throw new Error(
        `Device ${unauthorized.serial} is unauthorized. Please authorize USB debugging on the device.`
      );
    }
    throw new Error("No authorized Android devices connected");
  }

  if (authorizedDevices.length > 1) {
    const serials = authorizedDevices.map((d) => d.serial).join(", ");
    throw new Error(
      `Multiple devices connected. Specify serial parameter. Available: [${serials}]`
    );
  }

  return authorizedDevices[0].serial;
}

export async function getScreenSize(
  serial: string
): Promise<{ width: number; height: number }> {
  const output = await execAdbShell(serial, "wm size");

  const overrideMatch = output.match(/Override size:\s*(\d+)x(\d+)/);
  if (overrideMatch) {
    return {
      width: parseInt(overrideMatch[1], 10),
      height: parseInt(overrideMatch[2], 10),
    };
  }

  const match = output.match(/Physical size:\s*(\d+)x(\d+)/);
  if (match) {
    return {
      width: parseInt(match[1], 10),
      height: parseInt(match[2], 10),
    };
  }

  throw new Error(`Could not parse screen size from output: ${output}`);
}

export async function getDeviceProperty(
  serial: string,
  property: string,
  timeout?: number
): Promise<string> {
  return execAdbShell(serial, `getprop ${property}`, timeout);
}

/**
 * Whether adb reaches the device over the network rather than USB: an
 * `adb connect` address (host:port, [IPv6]:port), an IP address without its
 * port (`adb -s` matches it to the connected host:port), or a
 * wireless-debugging mDNS name. Emulator serials (emulator-5554) are not.
 */
export function isNetworkSerial(serial: string): boolean {
  return /^(\[[0-9a-f:.]+\]|[^\s:[\]]+):\d+$/i.test(serial) ||
    /^(\d{1,3}\.){3}\d{1,3}$/.test(serial) ||
    /^\[[0-9a-f:.]+\]$/i.test(serial) ||
    serial.includes("._adb-tls-connect._tcp");
}

/**
 * Whether the device a selector names is reached over the network. `adb -s`
 * also matches a network device by its host alone (phone.local for
 * phone.local:5555), which the text cannot tell from a USB serial, so when
 * the text does not say, adb is asked for the serial of the connection it
 * picks.
 */
export async function isNetworkTransport(
  serial: string,
  getSerialNo: (serial: string) => Promise<string> = async (s) =>
    (await execAdb(["-s", s, "get-serialno"], 5000)).stdout.trim()
): Promise<boolean> {
  if (isNetworkSerial(serial)) return true;
  try {
    return isNetworkSerial(await getSerialNo(serial));
  } catch {
    return false;
  }
}

/** Single-quote a string for the device shell. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}
