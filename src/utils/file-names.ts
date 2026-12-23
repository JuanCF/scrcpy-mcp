/**
 * The serial as part of a host file name: `192.168.1.5:5555` gives
 * `192.168.1.5_5555`. On Windows a colon does not have to fail: NTFS writes to
 * a hidden stream of the file named by what is before it.
 */
export function serialForFileName(serial: string): string {
  return serial.replace(/[^A-Za-z0-9._-]/g, "_")
}
