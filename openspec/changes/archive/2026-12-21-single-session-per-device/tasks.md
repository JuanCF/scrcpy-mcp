# Tasks

## 1. A port per session

- [x] 1.1 Start a feature branch from an up-to-date `main` and verify with `git status` that it is clean
- [x] 1.2 Add a unit test with adb mocked. Cover: the forwarding is requested for `tcp:0` and the port adb prints is returned; output without a port is an error; closing a session removes its own port, and only once when it is closed twice; a failed start removes the port it was given. Verify that it fails against the current code
- [x] 1.3 Implement it in `setupPortForwarding()`, `launchAndConnect()`, `closeSession()` and the session type, remove `SCRCPY_SERVER_PORT`, and adapt `tests/close-session.test.ts` and the tests that build a session by hand; verify that the tests and `npx tsc --noEmit` pass
- [x] 1.4 Update the session lifecycle and the `ScrcpySession` listing in `docs/PLAN.md`; verify with `grep -n "forward" docs/PLAN.md`

## 2. One operation at a time per device

- [x] 2.1 Add a unit test with adb and the launch mocked. Cover: two overlapping starts launch one server and return the same session; a start after a failed one is still attempted; a stop during a start leaves no session; two devices do not wait for each other; a start that waits when shutdown begins fails without launching, and `tests/stop-all-sessions.test.ts` still passes. Verify that it fails against the current code
- [x] 2.2 Implement the queue in `startSession()` and `stopSession()`, with the restart closing the old session directly; verify that the tests of 2.1 pass
- [x] 2.3 Make `stopSession()` return whether there was a session and use that in `connect_wifi`; verify that `npx vitest run tests/device.test.ts` passes with a case for a session that was still starting

## 3. The viewer belongs to the stream

- [x] 3.1 Add a unit test with ffplay replaced by a fake process. Cover: starting the stream again closes the earlier viewer, also when the session was replaced in between; stopping the stream closes it without a session; closing a session leaves it open; a rotation still reopens it. Verify that it fails against the current code
- [x] 3.2 Move `viewerProcess` from the session to the server entry in `src/utils/mjpeg.ts` and adapt `closeSession()` and `docs/PLAN.md`; verify that the test of 3.1 and `tests/mjpeg.test.ts` pass
- [x] 3.3 In `startSession()`, close a stored session that is no longer active before starting another; verify with a unit test that its port and decoder are released

## 4. Options and audio

- [x] 4.1 Move the audio claims from `src/tools/audio.ts` to `src/utils/audio.ts`, with a function that lists the audio users of a device, without changing behavior; verify that `npx vitest run tests/audio.test.ts` passes
- [x] 4.2 Add a unit test that calls the registered `start_session` handler. Cover every scenario of "Options left out keep what is running", "Defaults apply to a new session" and "A restart does not cut audio off" in the `scrcpy-session` spec. Verify that the recording cases fail against the current code
- [x] 4.3 Remove the defaults from the `start_session` schema, and implement the merge, the comparison and the refusal in `startSession()`; verify that the tests of 4.2 pass
- [x] 4.4 Make `ensureAudioSession()` use `startSession()` only, as the design describes; verify with unit tests that a restart for audio keeps the other options, the stream and its viewer, that a session whose audio was not available is restarted, that a session whose connection dropped passes its options on, and that conflicting audio settings give the same message as before
- [x] 4.5 Say in the `start_session` description and in `README.md` that options left out keep what is running, that the defaults are for a new session, and that a restart is refused while audio is in use; verify with `npx vitest run tests/skills.test.ts` and by reading the option table

## 5. Check the whole

- [x] 5.1 Verify that `npm run lint`, `npx tsc --noEmit`, `npm run build` and `npm run test` pass
- [x] 5.2 Verify that `npx vitest run --config vitest.integration.config.ts` passes on the Galaxy A04e, apart from the failures already known on that phone
- [x] 5.3 On the same phone, start an audio recording, call `start_session` without options and then with `stayAwake: true`; verify that the first succeeds, the second is refused, and the recording lasts until `audio_record_stop`
- [x] 5.4 On the same phone, call `start_session` twice at the same time; verify that one scrcpy server runs on the device and one forwarding is listed, and that neither is left after `stop_session`
- [x] 5.5 On the same phone, with a stream and its viewer open, restart the session with another option, then unplug and replug the cable and call `start_session`, then `start_video_stream`; verify that one window is open after each step and shows the current screen
- [x] 5.6 Start sessions for two serials at the same time, and stop one; verify with `adb forward --list` that each had its own port, and that a tap still reaches the other. Use a second phone only if the user agrees to it, as the others hold personal data; otherwise use the A04e over USB and over Wi-Fi

## Workflow follow-up

- Open a pull request, naming the device and Android version it was tested on.
- Tick items 1, 3, 4 and 5 of issue #111 once the pull request is merged.
- Archive the change.
