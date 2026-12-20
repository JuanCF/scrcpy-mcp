# Proposal

## Why

A screen recording keeps running on the device after the client quits (issue #111, item 6). Shutdown stops the streams, the sessions and the audio, but not `screenrecord`, so the device records until its time limit, usually 3 minutes.

Reproduced on a Galaxy A04e with the unmodified code: closing the server's stdin left `screenrecord` running until its time limit. Sending SIGINT to the server's process group stopped it promptly, and the pulled file played. In that case the local `adb` process dies and the device stops `screenrecord` by itself; a stop signal from the shutdown would then be a second one, which can leave the file unplayable.

## What Changes

- When the server shuts down, it tells every active screen recording to stop and to finish its file. This is the first thing shutdown does, because a client may kill the server half a second after asking it to stop.
- A recording cannot start once shutdown has begun.
- The recording's `adb` process gets its own process group, except on Windows, so that Ctrl+C reaches `screenrecord` only as the shutdown's one signal. On Windows, the shutdown signals a recording only if its `adb` is still running a moment later.

Out of scope:

- Copying the file to the host at shutdown. It stays on the device, at the path given to `screen_record_start`.
- A server that is killed without warning. Nothing can run then, and the recording goes on until its time limit.

## Capabilities

### New Capabilities

- `screen-recording`: how a screen recording on the device ends when the server goes away.

### Modified Capabilities

None.

## Impact

- Code: `src/utils/shutdown.ts`, `src/tools/vision.ts`, and a new `src/utils/screen-record.ts` for the recording state that both need.
- Tests: `tests/process.test.ts`, `tests/vision.test.ts` and a new unit test for the shutdown.
- Docs: `docs/PLAN.md` and the project structure in `AGENTS.md`.
- API: no change to names, schemas or messages.
- Dependencies: none.
