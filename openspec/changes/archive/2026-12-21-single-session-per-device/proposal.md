# Proposal

## Why

Starting, restarting and replacing a session can damage another session, or work that depends on one (issue #111, items 1, 3, 4 and 5):

- A plain `start_session` during an audio recording restarts the session without audio and ends the recording, with no hint of it in the reply.
- Every session uses the same port on the host. Starting two devices together can send one device's taps to the other, or make a start fail. A second scrcpy-mcp process on the computer collides in the same way.
- Two overlapping starts for one device leave a session nobody can stop. It holds the device's video encoder until the server exits. A `stop_session` during a start has a similar gap: it can report success and the session then appears.
- After the connection drops, for example because the cable was unplugged, starting the video stream again leaves the old viewer window open and frozen next to the new one.

Found by reading the code and the adb sources, not reproduced on a device.

## What Changes

- `start_session` treats an option that is left out as "keep what is running", not as a request for the default. A restart keeps the running session's other options. The defaults still apply when no session is running.
- When `start_session` would have to restart a session whose audio is being recorded, streamed or captured, it returns an error that names the use and how to stop it. `stop_session` still ends such a session.
- Each session gets a free port of its own, chosen by adb.
- Starts and stops for one device run one after the other, so a later start can reuse the session of an earlier one. Different devices do not wait for each other.
- A session whose connection dropped is cleaned up when a new one replaces it.
- The viewer window belongs to the video stream and not to the session. It stays open while a session restarts, and closes when the stream is stopped or started again.

Out of scope:

- Noticing a dropped connection and cleaning up or reconnecting before the next start.
- Cancelling a start that is under way. `stop_session` waits for it and then stops the session.
- Sharing one device between two scrcpy-mcp processes. They no longer collide on the port, but the device may still allow only one video encoder.

## Capabilities

### New Capabilities

- `scrcpy-session`: starting, reusing, restarting and stopping the scrcpy session of a device.
- `video-stream`: the MJPEG stream of a device's screen and its viewer window, across session changes.

### Modified Capabilities

None.

## Impact

- Code: `src/utils/scrcpy.ts`, `src/utils/mjpeg.ts`, `src/utils/audio.ts`, `src/utils/constants.ts`, and the tools in `src/tools/session.ts`, `audio.ts`, `video.ts` and `device.ts`.
- Tests: new unit tests, and changes to `tests/close-session.test.ts` and the tests that build a session by hand.
- Docs: `README.md` and `docs/PLAN.md`.
- API: the `start_session` input schema no longer carries defaults. They stay in the descriptions. No names or output schemas change.
- Dependencies: none.
