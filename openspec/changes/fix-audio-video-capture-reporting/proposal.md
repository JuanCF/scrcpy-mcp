# Proposal

## Why

The audio and video tools can report success for something that is not working, and hand over the wrong audio (issue #112):

- `audio_record_start` answers "recording" for a path that cannot be written. The error only shows at `audio_record_stop`, when the audio is already lost.
- The first clip, recording or playback of a session starts with old sound, from when the session began.
- `start_video_stream` answers "started" with a URL that never shows a picture when the session has no video.
- A viewer that stops reading makes the server's memory grow for as long as the stream runs.

All four are confirmed in the code. The first, second and fourth were also reproduced on the host, without a device; `design.md` has the measurements.

## What Changes

- `audio_record_start` checks the output path before it touches the session, and returns an error if the file cannot be written there.
- The recording is written in the requested `format` whatever the file name's extension. A path with no extension now works.
- Audio that arrives while nobody uses it is discarded, so every clip, recording and playback starts with the sound of that moment.
- An audio use that joins a running stream always starts on a whole sample. Today a second one can start in the middle of a sample, which gives noise or swapped channels.
- `start_video_stream` returns an error that says why and what to do when the session has no video or its decoder is not running. A stream that is already open is left alone.
- A viewer that stops reading is skipped until it catches up, and then gets the latest picture.

Out of scope:

- An ffmpeg that fails in the middle of a recording, for example because the disk filled up. It is still reported at `audio_record_stop`.
- A session whose decoder runs but has had no frame yet. The stream still starts, because the picture can come later.
- Restarting a session by itself to get its video back.

## Capabilities

### New Capabilities

- `audio-capture`: recording, clipping and playing the device's audio on the host: where a recording is written, and which sound a capture starts with.

### Modified Capabilities

- `video-stream`: adds when starting a stream is an error, and how a viewer that stops reading is treated. The existing requirements do not change.

## Impact

- Code: `src/utils/audio.ts`, `src/tools/audio.ts`, `src/tools/video.ts`, `src/utils/mjpeg.ts`, and the order of two steps in `src/utils/scrcpy.ts`.
- Tests: `tests/audio.test.ts` (two tests expect the old pause and change), `tests/mjpeg.test.ts`, and new tests for the two start tools.
- Docs: `README.md`, `docs/PLAN.md`, `docs/AUDIO_PLAN.md`.
- API: no change to names or schemas. Two cases that answered success now answer an error. A recording's `localPath` is returned as an absolute path. An `opus` recording is always an Ogg Opus file, also when the name ends in `.webm` or `.mka`, which today selects that container.
- Dependencies: none.
