# Tasks

## 1. Audio starts with the present

- [x] 1.1 Start a feature branch from an up-to-date `main` and verify with `git status` that only this change's files are new
- [x] 1.2 In `tests/audio.test.ts`, replace "keeps the socket paused until the first sink attaches" and "flushes the header-overflow bytes into the first sink" with tests of the new behavior: the socket is resumed when the hub starts; the overflow and audio that arrives with no sink are dropped; an overflow that ends inside a packet header keeps the framing right. Verify that they fail against the current code
- [x] 1.3 Add unit tests for the alignment: a sink that joins after 1, 2, 3 and 4 bytes of a sample starts at the next whole one, also when the bytes to skip span two chunks; a sink already attached loses nothing. Verify that they fail against the current code
- [x] 1.4 Implement both in `startAudioHub()` and `attachAudioSink()`, remove `pending`, and correct the comments; verify that `npx vitest run tests/audio.test.ts` passes
- [x] 1.5 In `src/utils/scrcpy.ts`, start the hub before the wait for the first video frame; verify with a unit test that audio sent during the wait does not reach a sink attached afterwards, and that a start that fails during the wait leaves no hub
- [x] 1.6 Update the hub section of `docs/AUDIO_PLAN.md` with the flowing socket and the alignment; verify by reading it against the code

## 2. Recording path and format

- [x] 2.1 Add unit tests that call the registered `audio_record_start` handler with the session mocked. Cover a missing folder, a parent that is a file, a path that is a folder, a folder and a file without write permission (skipped on Windows and for root), and that no session is started or restarted in any of them. Verify that they fail against the current code
- [x] 2.2 Resolve and check the path before `ensureAudioSession()`; verify that the tests of 2.1 pass and that a recording to a good relative path returns the absolute one
- [x] 2.3 Add tests with the real ffmpeg for `createRecordingSink()`: no extension, `opus` to `.wav`, `wav` to `.opus`, and an absolute path whose name has a colon (skipped on Windows). Check the file's first bytes (`RIFF`, `OggS`). Add a test through the `audio_record_start` handler that a relative name with a colon reaches ffmpeg as an absolute path. Verify that they fail against the current code, except the one with the absolute path, which already works there
- [x] 2.4 Pass `-f` in `createRecordingSink()`; verify that the tests of 2.3 pass
- [x] 2.5 Say in the `localPath` and `format` descriptions, `README.md` and `docs/PLAN.md` that the folder must exist and that `format`, not the extension, decides the content; verify with `npx vitest run tests/skills.test.ts tests/schema.test.ts`

## 3. Video stream

- [x] 3.1 Add unit tests that call the registered `start_video_stream` handler. Cover: no video; decoder not running; an open stream and its viewer left alone in both cases; a running decoder without a frame still starts. Verify that the error cases fail against the current code
- [x] 3.2 Add the two checks in `src/tools/video.ts`; verify that the tests of 3.1 and `tests/viewer-lifecycle.test.ts` pass
- [x] 3.3 Add tests in `tests/mjpeg.test.ts` with changing frames and a client that stops reading. Cover: what the server holds for it stays bounded; another client keeps getting new frames; the stalled client gets the latest frame once it reads again, with the screen still. Verify that the first fails against the current code
- [x] 3.4 Track the last frame per client and skip a full one in `src/utils/mjpeg.ts`; verify that `npx vitest run tests/mjpeg.test.ts` passes
- [x] 3.5 Update the `start_video_stream` section of `docs/PLAN.md` and add the no-video error to the troubleshooting in `README.md`; verify by reading both against the code

## 4. Check the whole

- [x] 4.1 Verify that `npm run lint`, `npx tsc --noEmit`, `npm run build` and `npm run test` pass
- [x] 4.2 On the Galaxy A04e, start a session with audio, play a sound that changes over time for a minute, then capture a 5 s clip. Do it with the unmodified build and with this one, and verify that only the first starts with old sound and that the new clip lasts about 5 s
- [x] 4.3 On the same phone, start a clip during a recording ten times and verify that every clip and the recording sound clean
- [x] 4.4 On the same phone, open a stream, pause the viewer process for 30 s with the screen changing (`kill -STOP`, then `-CONT`), and verify that the server's memory stays level and the window then shows the current screen
- [x] 4.5 Verify that `npx vitest run --config vitest.integration.config.ts` passes on the same phone, apart from the failures already known on it

## Workflow follow-up

- Open a pull request, naming the device and Android version it was tested on.
- Tick the four items of issue #112 once the pull request is merged.
- Archive the change.
