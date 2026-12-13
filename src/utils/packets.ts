// With send_frame_meta=true the scrcpy server puts a 12-byte header before
// every packet it writes to the video and audio sockets: a 64-bit PTS whose top
// bits are flags, then the 32-bit payload size. scrcpy 4.0 moved the flags down
// one bit to make room for a session packet, which the video socket gets
// before each encoder session (at the start and on every rotation): 12 bytes,
// the session flag in the first one, then the width and height, no payload.

const HEADER_SIZE = 12
const EMPTY: Buffer = Buffer.alloc(0)

export type PacketLayout = "v3" | "v4"

export type Packet =
  | { kind: "media"; data: Buffer; keyFrame: boolean }
  | { kind: "config"; data: Buffer }
  | { kind: "session"; width: number; height: number }

interface Flags {
  session: number | null
  config: number
  keyFrame: number
}

// Bit positions in the first byte of the header.
const FLAGS: Record<PacketLayout, Flags> = {
  v3: { session: null, config: 0x80, keyFrame: 0x40 },
  v4: { session: 0x80, config: 0x40, keyFrame: 0x20 },
}

/**
 * Split a framed scrcpy stream into packets. Chunks may split it anywhere,
 * including inside a header; whatever is incomplete waits for the next chunk.
 */
export function createPacketReader(
  layout: PacketLayout,
  onPacket: (packet: Packet) => void
): (chunk: Buffer) => void {
  const flags = FLAGS[layout]
  let pending: Buffer = EMPTY

  return (chunk: Buffer): void => {
    const data = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk
    let position = 0

    while (data.length - position >= HEADER_SIZE) {
      const first = data[position]
      if (flags.session !== null && (first & flags.session) !== 0) {
        onPacket({
          kind: "session",
          width: data.readUInt32BE(position + 4),
          height: data.readUInt32BE(position + 8),
        })
        position += HEADER_SIZE
        continue
      }

      const size = data.readUInt32BE(position + 8)
      const end = position + HEADER_SIZE + size
      if (end > data.length) break

      const payload = data.subarray(position + HEADER_SIZE, end)
      onPacket((first & flags.config) !== 0
        ? { kind: "config", data: payload }
        : { kind: "media", data: payload, keyFrame: (first & flags.keyFrame) !== 0 })
      position = end
    }

    pending = position < data.length ? Buffer.from(data.subarray(position)) : EMPTY
  }
}
