import { describe, it, expect, beforeAll, afterAll } from "vitest"
import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import { deflateRawSync } from "zlib"
import { apkPackageName, manifestPackageName } from "../src/utils/apk.js"

// Binary AndroidManifest.xml and zip files are built here rather than kept as
// fixtures. The parser was also checked against real APKs: one built by
// aapt2 and two pulled from a Galaxy A04e (all with UTF-16 string pools).

const NO_INDEX = 0xffffffff
const TYPE_STRING = 0x03

function stringPool(strings: string[], utf8: boolean): Buffer {
  const encoded = strings.map((value) => {
    if (utf8) {
      const bytes = Buffer.from(value, "utf8")
      return Buffer.concat([Buffer.from([value.length, bytes.length]), bytes, Buffer.from([0])])
    }
    const length = Buffer.alloc(2)
    length.writeUInt16LE(value.length)
    return Buffer.concat([length, Buffer.from(value, "utf16le"), Buffer.alloc(2)])
  })
  const offsets = Buffer.alloc(4 * strings.length)
  let offset = 0
  encoded.forEach((entry, i) => {
    offsets.writeUInt32LE(offset, i * 4)
    offset += entry.length
  })
  let data = Buffer.concat(encoded)
  if (data.length % 4) data = Buffer.concat([data, Buffer.alloc(4 - (data.length % 4))])
  const header = Buffer.alloc(28)
  header.writeUInt16LE(0x0001, 0)
  header.writeUInt16LE(28, 2)
  header.writeUInt32LE(28 + offsets.length + data.length, 4)
  header.writeUInt32LE(strings.length, 8)
  header.writeUInt32LE(utf8 ? 1 << 8 : 0, 16)
  header.writeUInt32LE(28 + offsets.length, 20)
  return Buffer.concat([header, offsets, data])
}

interface Attribute {
  name: number
  rawValue: number
  dataType: number
  data: number
  ns?: number
}

function startElement(name: number, attributes: Attribute[]): Buffer {
  const chunk = Buffer.alloc(16 + 20 + 20 * attributes.length)
  chunk.writeUInt16LE(0x0102, 0)
  chunk.writeUInt16LE(16, 2)
  chunk.writeUInt32LE(chunk.length, 4)
  chunk.writeUInt32LE(1, 8)
  chunk.writeUInt32LE(NO_INDEX, 12)
  chunk.writeUInt32LE(NO_INDEX, 16)
  chunk.writeUInt32LE(name, 20)
  chunk.writeUInt16LE(20, 24)
  chunk.writeUInt16LE(20, 26)
  chunk.writeUInt16LE(attributes.length, 28)
  attributes.forEach((attribute, i) => {
    const at = 36 + i * 20
    chunk.writeUInt32LE(attribute.ns ?? NO_INDEX, at)
    chunk.writeUInt32LE(attribute.name, at + 4)
    chunk.writeUInt32LE(attribute.rawValue, at + 8)
    chunk.writeUInt16LE(8, at + 12)
    chunk.writeUInt8(attribute.dataType, at + 15)
    chunk.writeUInt32LE(attribute.data, at + 16)
  })
  return chunk
}

function binaryXml(...chunks: Buffer[]): Buffer {
  const header = Buffer.alloc(8)
  header.writeUInt16LE(0x0003, 0)
  header.writeUInt16LE(8, 2)
  header.writeUInt32LE(8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0), 4)
  return Buffer.concat([header, ...chunks])
}

// strings: 0 versionCode, 1 package, 2 manifest, 3 com.example.app
function manifest(utf8: boolean, packageAttribute: Partial<Attribute> = {}): Buffer {
  return binaryXml(
    stringPool(["versionCode", "package", "manifest", "com.example.app"], utf8),
    startElement(2, [
      { name: 0, rawValue: NO_INDEX, dataType: 0x10, data: 1 },
      { name: 1, rawValue: 3, dataType: TYPE_STRING, data: 3, ...packageAttribute },
    ])
  )
}

interface ZipEntry {
  name: string
  data: Buffer
  deflate?: boolean
}

function zip(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name)
    const data = entry.deflate ? deflateRawSync(entry.data) : entry.data
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(entry.deflate ? 8 : 0, 8)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(entry.deflate ? 8 : 0, 10)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(entry.data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, name, data)
    centrals.push(central, name)
    offset += local.length + name.length + data.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

describe("manifestPackageName", () => {
  it("reads the package from a UTF-16 string pool", () => {
    expect(manifestPackageName(manifest(false))).toBe("com.example.app")
  })

  it("reads the package from a UTF-8 string pool", () => {
    expect(manifestPackageName(manifest(true))).toBe("com.example.app")
  })

  it("reads a package stored only as a typed string value", () => {
    expect(manifestPackageName(manifest(false, { rawValue: NO_INDEX }))).toBe("com.example.app")
  })

  it("ignores a namespaced package attribute placed before the real one", () => {
    // strings: 0 package, 1 manifest, 2 com.example.app, 3 com.attacker.app, 4 a namespace URI
    const xml = binaryXml(
      stringPool(["package", "manifest", "com.example.app", "com.attacker.app", "http://example.com/ns"], false),
      startElement(1, [
        { ns: 4, name: 0, rawValue: 3, dataType: TYPE_STRING, data: 3 },
        { name: 0, rawValue: 2, dataType: TYPE_STRING, data: 2 },
      ])
    )
    expect(manifestPackageName(xml)).toBe("com.example.app")
  })

  it("returns null without a package attribute", () => {
    expect(manifestPackageName(manifest(false, { name: 0 }))).toBeNull()
  })

  it("returns null when the root element is not <manifest>", () => {
    const xml = binaryXml(
      stringPool(["package", "application", "com.example.app"], false),
      startElement(1, [{ name: 0, rawValue: 2, dataType: TYPE_STRING, data: 2 }])
    )
    expect(manifestPackageName(xml)).toBeNull()
  })

  it("returns null for text XML and for truncated input", () => {
    expect(manifestPackageName(Buffer.from('<manifest package="com.example.app"/>'))).toBeNull()
    expect(manifestPackageName(manifest(false).subarray(0, 40))).toBeNull()
  })
})

describe("apkPackageName", () => {
  let dir: string
  const write = (name: string, data: Buffer): string => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, data)
    return file
  }

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "scrcpy-mcp-apk-"))
  })

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it("reads the manifest of an APK whose entries are compressed", async () => {
    const apk = write("deflated.apk", zip([
      { name: "classes.dex", data: Buffer.alloc(64, 1), deflate: true },
      { name: "AndroidManifest.xml", data: manifest(false), deflate: true },
    ]))
    expect(await apkPackageName(apk)).toBe("com.example.app")
  })

  it("reads the manifest of an APK whose entries are stored", async () => {
    const apk = write("stored.apk", zip([{ name: "AndroidManifest.xml", data: manifest(true) }]))
    expect(await apkPackageName(apk)).toBe("com.example.app")
  })

  it("returns null for a zip without a manifest, and for a file that is not a zip", async () => {
    expect(await apkPackageName(write("empty.apk", zip([{ name: "a.txt", data: Buffer.from("a") }])))).toBeNull()
    expect(await apkPackageName(write("text.apk", Buffer.from("not a zip at all")))).toBeNull()
  })
})
