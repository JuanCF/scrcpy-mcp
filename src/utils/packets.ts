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

/**
 * Pass on the media payload of a framed stream as it arrives, a piece at a
 * time, without waiting for a packet to be complete. For audio, where any run
 * of PCM can be played or written: nothing is held back, so what arrives while
 * nobody listens can be dropped at once, and what has arrived when the stream
 * ends has already been passed on.
 */
export function createPayloadStream(
  layout: PacketLayout,
  onMedia: (data: Buffer) => void
): (chunk: Buffer) => void {
  const flags = FLAGS[layout]
  let header: Buffer = EMPTY
  // Payload bytes still to come in the current packet, and whether they are media.
  let remaining = 0
  let media = false

  return (chunk: Buffer): void => {
    let position = 0

    while (position < chunk.length) {
      if (remaining > 0) {
        const end = Math.min(chunk.length, position + remaining)
        if (media) onMedia(chunk.subarray(position, end))
        remaining -= end - position
        position = end
        continue
      }

      const needed = HEADER_SIZE - header.length
      const take = chunk.subarray(position, position + needed)
      position += take.length
      header = header.length > 0 ? Buffer.concat([header, take]) : Buffer.from(take)
      if (header.length < HEADER_SIZE) break

      const first = header[0]
      const isSession = flags.session !== null && (first & flags.session) !== 0
      remaining = isSession ? 0 : header.readUInt32BE(8)
      media = !isSession && (first & flags.config) === 0
      header = EMPTY
    }
  }
}
