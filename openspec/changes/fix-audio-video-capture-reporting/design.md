# Design

## Context

See proposal.md for the motivation. The relevant state of the code:

- `audio_record_start` waits for ffmpeg's `spawn` event only. `getAvailableBytes()` hides a missing folder: when `statfs` fails it reports unlimited space.
- The scrcpy audio socket is paused when the hub gets it. `attachAudioSink()` resumes it for the first sink, and nothing pauses it again, so only the first sink of a session gets old audio. `docs/AUDIO_PLAN.md` (D4) already says that audio nobody listens to is discarded and never buffered, so the pause goes against the plan.
- A session with `videoAvailable: false`, or whose decoder died, still counts as active and is reused by `start_video_stream`.
- The MJPEG server keeps one `lastFrame` for all clients and ignores the result of `res.write()`.

## Measurements

Made on the code at `80aaa3e`, on the host, with no device.

**ffmpeg**, the bundled 7.0.2, with the arguments of the recording sink, fed at real-time speed for 3 s:

| Output | Exit code | Ended after |
| --- | ---: | ---: |
| No extension | 234 | 3.0 s |
| Missing folder | 254 | 3.0 s |
| `opus` in a `.wav` file | 218 | 3.5 s |
| `wav` in an `.opus` file | 234 | 3.5 s |
| No extension, with `-f wav` | 0 | valid file |
| `opus` in a `.wav` file, with `-f ogg` | 0 | valid file |
| `opus` in an `.opus` file, with `-f opus` | 0 | valid file |
| A folder, with `-f wav` | 235 | 3.0 s |

The failures show only once the input ends, so watching ffmpeg for a moment after the start would not find them.

**Old audio**: the real hub on a local TCP connection, fed with framed PCM that carries the time it was sent. A sink attached after 10 s got audio from 0.06 s as its first sound, and 9.9 s of audio in 2 s. How much waits on a real device depends on the buffers along the way.

**Split samples**: in the same run, pieces of 1 and 3 bytes over a multiple of 4 reached the sink. A sink that joins between two such pieces starts in the middle of a sample.

**Stalled viewer**: a client that stopped reading, with a 100 KB write every 33 ms, had 12.7 MB queued after 5 s, growing by about 3 MB per second.

## Results with the change

Galaxy A04e (SM-A042M, Android 14), over USB, driving `dist/index.js` over stdio.

| Check | Result |
| --- | --- |
| 5 s clip after 20 s with no audio use | 5.03 s of audio in 5.05 s; no backlog |
| Recording to a missing folder | Error in 19 ms that names the folder; the session keeps running |
| Recording to a path with no extension | Valid WAV file |
| 2 s clip during that recording | 1.98 s; the recording went on and stopped cleanly |
| One client stalled for 30 s, screen changing | Server memory 112, 137, 162, then 164 MB for the last 18 s; the other client got 14.8 MB of frames |

The clips were measured by length, not by ear. The stalled client was a paused network connection, not a stopped ffplay window.

## Goals / Non-Goals

**Goals:**
- Report a problem at the start call, before the session is restarted or the device muted.
- Keep the hub free of any buffer of its own.

**Non-Goals:**
- A general check that ffmpeg is healthy while it records.

## Decisions

### Check the output path before the session
`audio_record_start` resolves `localPath` to an absolute path and checks it before `ensureAudioSession()`, because that call can restart the session and mute the device. The check: the parent exists, is a folder and is writable; the path is not a folder; if the file exists, it is writable.

The absolute path also keeps ffmpeg from reading a name such as `take:1.wav` as a protocol.

- *Open the file to test it*: the most exact check, but it leaves an empty file behind when a later step fails.
- *Watch ffmpeg for a moment*: does not find these failures, as measured.
- *Create the missing folder*: hides a typing error in the path.

### Pass the format with `-f`
`-f wav` for `wav` and `-f opus` for `opus`. The extension then has no say.

- *Refuse an extension that does not match*: `format` defaults to `wav`, so a caller who only gives `take.opus` would get an error. The reply already states the format used.

The clip sink names its own temporary file, so it does not change.

### Keep the socket flowing from the start of the hub
`startAudioHub()` passes the header overflow through the parser, which keeps the packet framing right, and then resumes the socket. With no sink, `deliver` drops the audio. `pending` and the resume in `attachAudioSink()` go away.

The cost is that a session with audio always carries 192 KB/s from the device, also when idle. Audio is off unless asked for, and the same already happens after the first sink today.

- *Stay paused and drain when a sink attaches*: there is no reliable sign of where the old audio ends.
- *Drop packets by their timestamp*: needs the device's clock matched to the host's.

### Start the hub before the wait for the first video frame
`launchSessionImpl()` waits up to 10 s for the first frame and only then starts the hub. An audio tool that started the session attaches right after, so it would get the audio of that wait. The hub is started before the wait. The error path already stops it.

### Align each sink to a sample
The hub counts the PCM bytes that have passed, sinks or not. A new sink gets the number of bytes left to the next multiple of 4 (2 channels of 2 bytes) and that many are skipped for it alone. This is needed because of the decision above: until now the first sink always started at the first byte of the stream. It also corrects a second sink, which has the problem today.

- *Deliver whole samples only, holding back the rest*: keeps bytes back from every sink all the time to solve a problem of the first piece.

### Check for video in `start_video_stream`
After the session is there, and before `startMjpegServer()`, which would replace an open stream: an error if `videoAvailable` is false, and another if `videoProcess` is null. The second tells the caller to stop the session first, because starting again reuses it.

No frame yet is not an error: a rotation clears the frame for a moment, and a screen that is off may not give one.

### Track the last frame per client
`clients` becomes a map from the response to the last frame sent to it. On each tick a client is skipped if `res.writableNeedDrain` is true or it already has the latest frame. The first frame, sent on connection, is recorded in the same way, which also ends the repeat of that frame on the next tick.

A frame is larger than the stream's buffer limit, so a client is "full" after each write until the system has taken the frame. For a client that reads, that is well within a tick. At most the frame of the connection or of one tick waits in the server.

- *Disconnect a stalled client*: closes the viewer window when it is only paused.
- *Send on `drain`*: a little earlier than the next tick, for more state to look after.

## Risks / Trade-offs

- [A first recording no longer has the sound between the session start and the call] → That is the intent. A caller who wants it starts the recording before the action.
- [On Windows, the check for write permission does not look at access lists] → A folder that is refused that way is still reported at `audio_record_stop`, as today.
- [The folder can disappear after the check] → Also reported at `audio_record_stop`.
- [Someone relies on `.webm` or `.mka` with `opus`] → They now get Ogg Opus under that name; most players look at the content. It is noted in the README.
