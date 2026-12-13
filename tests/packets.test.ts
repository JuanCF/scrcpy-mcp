import { describe, it, expect } from "vitest"
import { createPacketReader, createPayloadStream, Packet, PacketLayout } from "../src/utils/packets.js"
import { packetLayout } from "../src/utils/scrcpy.js"

function header(flags: number, size: number): Buffer {
  const buffer = Buffer.alloc(12)
  buffer[0] = flags
  buffer.writeUInt32BE(size, 8)
  return buffer
}

function framed(flags: number, payload: string): Buffer {
  const data = Buffer.from(payload)
  return Buffer.concat([header(flags, data.length), data])
}

function session(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(12)
  buffer.writeUInt32BE(0x80000000, 0)
  buffer.writeUInt32BE(width, 4)
  buffer.writeUInt32BE(height, 8)
  return buffer
}

function read(layout: PacketLayout, chunks: Buffer[]): Packet[] {
  const packets: Packet[] = []
  const feed = createPacketReader(layout, (packet) => packets.push(packet))
  for (const chunk of chunks) feed(chunk)
  return packets
}

const media = (data: string, keyFrame = false): Packet =>
  ({ kind: "media", data: Buffer.from(data), keyFrame })

describe("createPacketReader", () => {
  it("reads scrcpy 3.x packets, flags in the top two bits", () => {
    const stream = Buffer.concat([
      framed(0x80, "sps-pps"),
      framed(0x40, "idr"),
      framed(0x00, "p-frame"),
    ])
    expect(read("v3", [stream])).toEqual([
      { kind: "config", data: Buffer.from("sps-pps") },
      media("idr", true),
      media("p-frame"),
    ])
  })

  it("reads scrcpy 4.x packets and the session packets between encoders", () => {
    const stream = Buffer.concat([
      framed(0x40, "sps-pps"),
      framed(0x20, "idr"),
      framed(0x00, "p-frame"),
      session(1024, 464),
      framed(0x40, "sps-pps-2"),
    ])
    expect(read("v4", [stream])).toEqual([
      { kind: "config", data: Buffer.from("sps-pps") },
      media("idr", true),
      media("p-frame"),
      { kind: "session", width: 1024, height: 464 },
      { kind: "config", data: Buffer.from("sps-pps-2") },
    ])
  })

  it("gives the same packets wherever the chunks split the stream", () => {
    const stream = Buffer.concat([
      framed(0x40, "sps-pps"),
      session(464, 1024),
      framed(0x00, "p-frame"),
      framed(0x00, ""),
    ])
    const whole = read("v4", [stream])
    expect(whole).toHaveLength(4)
    for (let split = 0; split <= stream.length; split++) {
      const parts = [stream.subarray(0, split), stream.subarray(split)]
      expect(read("v4", parts), `split at ${split}`).toEqual(whole)
    }
    expect(read("v4", [...stream].map((byte) => Buffer.from([byte])))).toEqual(whole)
  })

  it("waits for a packet whose payload has not all arrived", () => {
    const packet = framed(0x00, "p-frame")
    expect(read("v3", [packet.subarray(0, packet.length - 1)])).toEqual([])
  })
})

describe("createPayloadStream", () => {
  const stream = Buffer.concat([
    framed(0x40, "config"),
    framed(0x00, "first"),
    session(464, 1024),
    framed(0x00, ""),
    framed(0x20, "second"),
  ])

  function payload(chunks: Buffer[]): string {
    const pieces: Buffer[] = []
    const feed = createPayloadStream("v4", (data) => pieces.push(Buffer.from(data)))
    for (const chunk of chunks) feed(chunk)
    return Buffer.concat(pieces).toString()
  }

  it("passes on the media payload only, wherever the chunks split the stream", () => {
    for (let split = 0; split <= stream.length; split++) {
      const parts = [stream.subarray(0, split), stream.subarray(split)]
      expect(payload(parts), `split at ${split}`).toBe("firstsecond")
    }
    expect(payload([...stream].map((byte) => Buffer.from([byte])))).toBe("firstsecond")
  })

  it("passes on part of a packet as soon as it arrives", () => {
    const packet = framed(0x00, "partial")
    expect(payload([packet.subarray(0, packet.length - 3)])).toBe("part")
  })
})

describe("packetLayout", () => {
  it("follows the server version", () => {
    expect(packetLayout("3.3.4")).toBe("v3")
    expect(packetLayout("4.0")).toBe("v4")
    expect(packetLayout("5.1")).toBe("v4")
  })
})
