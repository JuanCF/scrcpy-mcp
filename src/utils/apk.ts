import { open } from "fs/promises"
import { inflateRawSync } from "zlib"

// Reads an APK's package name on the host, without aapt: an APK is a zip, and
// the name is the `package` attribute of AndroidManifest.xml, which is stored
// in Android's binary XML format. Only the zip's directory and that one entry
// are read, so a large APK costs little.

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_ENTRY_SIGNATURE = 0x02014b50
const LOCAL_HEADER_SIGNATURE = 0x04034b50
const EOCD_MIN_SIZE = 22
const MAX_ZIP_COMMENT = 0xffff
const MANIFEST_ENTRY = "AndroidManifest.xml"
// A manifest is a few kilobytes; anything far larger is not one.
const MAX_MANIFEST_SIZE = 16 * 1024 * 1024

const RES_XML_TYPE = 0x0003
const RES_STRING_POOL_TYPE = 0x0001
const RES_XML_START_ELEMENT_TYPE = 0x0102
const STRING_POOL_UTF8_FLAG = 1 << 8
const NO_INDEX = 0xffffffff
const TYPE_STRING = 0x03

/** The package name an APK declares, or null if it cannot be read. */
export async function apkPackageName(apkPath: string): Promise<string | null> {
  const manifest = await readZipEntry(apkPath, MANIFEST_ENTRY)
  return manifest ? manifestPackageName(manifest) : null
}

/** One entry of a zip file, uncompressed, or null if it is not there. */
async function readZipEntry(zipPath: string, entryName: string): Promise<Buffer | null> {
  const file = await open(zipPath, "r")
  try {
    const { size } = await file.stat()
    const read = async (position: number, length: number): Promise<Buffer> => {
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await file.read(buffer, 0, length, position)
      return buffer.subarray(0, bytesRead)
    }

    // The end-of-central-directory record closes the file, after a comment of
    // up to 64 KiB.
    const tailLength = Math.min(size, EOCD_MIN_SIZE + MAX_ZIP_COMMENT)
    const tail = await read(size - tailLength, tailLength)
    let eocd = -1
    for (let i = tail.length - EOCD_MIN_SIZE; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD_SIGNATURE) {
        eocd = i
        break
      }
    }
    if (eocd < 0) return null
    const entryCount = tail.readUInt16LE(eocd + 10)
    const directorySize = tail.readUInt32LE(eocd + 12)
    const directoryOffset = tail.readUInt32LE(eocd + 16)

    const directory = await read(directoryOffset, directorySize)
    let at = 0
    for (let n = 0; n < entryCount && at + 46 <= directory.length; n++) {
      if (directory.readUInt32LE(at) !== CENTRAL_ENTRY_SIGNATURE) return null
      const method = directory.readUInt16LE(at + 10)
      const compressedSize = directory.readUInt32LE(at + 20)
      const uncompressedSize = directory.readUInt32LE(at + 24)
      const nameLength = directory.readUInt16LE(at + 28)
      const extraLength = directory.readUInt16LE(at + 30)
      const commentLength = directory.readUInt16LE(at + 32)
      const localOffset = directory.readUInt32LE(at + 42)
      const name = directory.toString("utf8", at + 46, at + 46 + nameLength)
      at += 46 + nameLength + extraLength + commentLength
      if (name !== entryName) continue

      if (uncompressedSize > MAX_MANIFEST_SIZE || compressedSize > MAX_MANIFEST_SIZE) return null
      const local = await read(localOffset, 30)
      if (local.length < 30 || local.readUInt32LE(0) !== LOCAL_HEADER_SIGNATURE) return null
      const dataOffset = localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28)
      const data = await read(dataOffset, compressedSize)
      if (method === 0) return data
      if (method === 8) return inflateRawSync(data)
      return null
    }
    return null
  } finally {
    await file.close()
  }
}

/**
 * The `package` attribute of the root <manifest> element of a binary
 * AndroidManifest.xml, or null if there is none. Exported for tests.
 */
export function manifestPackageName(xml: Buffer): string | null {
  if (xml.length < 8 || xml.readUInt16LE(0) !== RES_XML_TYPE) return null
  let strings: string[] = []
  let at = xml.readUInt16LE(2)
  while (at + 8 <= xml.length) {
    const type = xml.readUInt16LE(at)
    const headerSize = xml.readUInt16LE(at + 2)
    const chunkSize = xml.readUInt32LE(at + 4)
    if (chunkSize < 8 || at + chunkSize > xml.length) return null

    if (type === RES_STRING_POOL_TYPE) {
      strings = readStringPool(xml.subarray(at, at + chunkSize))
    } else if (type === RES_XML_START_ELEMENT_TYPE) {
      // The first element is the root; only <manifest> carries the package.
      const ext = at + headerSize
      if (strings[xml.readUInt32LE(ext + 4)] !== "manifest") return null
      const attributeStart = xml.readUInt16LE(ext + 8)
      const attributeSize = xml.readUInt16LE(ext + 10)
      const attributeCount = xml.readUInt16LE(ext + 12)
      for (let i = 0; i < attributeCount; i++) {
        const attr = ext + attributeStart + i * attributeSize
        // Android reads only the unnamespaced `package` attribute.
        if (xml.readUInt32LE(attr) !== NO_INDEX) continue
        if (strings[xml.readUInt32LE(attr + 4)] !== "package") continue
        const rawValue = xml.readUInt32LE(attr + 8)
        if (rawValue !== NO_INDEX) return strings[rawValue] ?? null
        const dataType = xml.readUInt8(attr + 15)
        return dataType === TYPE_STRING ? strings[xml.readUInt32LE(attr + 16)] ?? null : null
      }
      return null
    }
    at += chunkSize
  }
  return null
}

/** The strings of a ResStringPool chunk, UTF-8 or UTF-16. */
function readStringPool(chunk: Buffer): string[] {
  const stringCount = chunk.readUInt32LE(8)
  const utf8 = (chunk.readUInt32LE(16) & STRING_POOL_UTF8_FLAG) !== 0
  const stringsStart = chunk.readUInt32LE(20)
  const headerSize = chunk.readUInt16LE(2)
  const strings: string[] = []
  for (let i = 0; i < stringCount; i++) {
    let at = stringsStart + chunk.readUInt32LE(headerSize + i * 4)
    if (utf8) {
      // Two lengths, each in one or two bytes: UTF-16 units, then UTF-8 bytes.
      at += chunk[at] & 0x80 ? 2 : 1
      let length = chunk[at]
      if (length & 0x80) {
        length = ((length & 0x7f) << 8) | chunk[at + 1]
        at += 2
      } else {
        at += 1
      }
      strings.push(chunk.toString("utf8", at, at + length))
    } else {
      // A length in UTF-16 units, in one or two 16-bit words.
      let length = chunk.readUInt16LE(at)
      if (length & 0x8000) {
        length = ((length & 0x7fff) << 16) | chunk.readUInt16LE(at + 2)
        at += 4
      } else {
        at += 2
      }
      strings.push(chunk.toString("utf16le", at, at + length * 2))
    }
  }
  return strings
}
