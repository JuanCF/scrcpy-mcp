# Tasks

## 1. Reproduce

- [x] 1.1 Start a feature branch from an up-to-date `main` and build it. On the Galaxy A04e, start a recording with the current code and close the server's stdin; then repeat with SIGINT sent to the server's process group, as a terminal does. Verify by writing down in `design.md`, for each case, how long `screenrecord` kept running (`adb shell pgrep screenrecord`) and whether the pulled file plays (`ffprobe`)

## 2. Stop recordings at shutdown

- [x] 2.1 Move the recording maps, `FinishedRecording`, `screenrecordPattern()` and the function that stops `screenrecord` on the device from `src/tools/vision.ts` to `src/utils/screen-record.ts`, without changing behavior, and list the file in `AGENTS.md`; verify that `npx vitest run tests/process.test.ts tests/vision.test.ts` and `npx tsc --noEmit` pass
- [x] 2.2 Add a unit test with adb mocked. Cover: every active recording is signalled; the signal is repeated when no process was found and the local process still runs, and not once one was found; the stop ends when the local process closes and never kills it; a failing adb command does not reject; `screen_record_start` returns an error after shutdown began, also when it began while the device was being resolved, and starts no process. Verify that it fails against the current code
- [x] 2.3 Implement the refusal and the shutdown stop in `src/utils/screen-record.ts`, and use the refusal in `screen_record_start`; verify that the test of 2.2 passes
- [x] 2.4 In `stopEverything()`, start the recordings' stop before anything else and wait for it with the rest, and update its comment; verify with a unit test that the signal is sent before the streams and sessions are stopped
- [x] 2.5 Keep the recording's `adb` out of reach of Ctrl+C (`detached`, or `windowsHide` on Windows), because a second stop signal can leave the file unplayable (see `design.md`); verify with a unit test of the spawn options
- [x] 2.6 Send the signal only to a `screenrecord` that still catches SIGINT, repeat a command that failed, and wait for a `screen_record_stop` in progress; verify with unit tests, and on the phone with a stop signal sent before the shutdown and with SIGINT during a stop
- [x] 2.7 Update the screen recording section of `docs/PLAN.md`, which also still names `pkill`; verify with `grep -n screenrecord docs/PLAN.md`

## 3. Check on a device

- [x] 3.1 Verify that `npm run lint`, `npx tsc --noEmit`, `npm run build` and `npm run test` pass
- [x] 3.2 Repeat both cases of 1.1 with the new build, and close stdin right after `screen_record_start` is sent as a third. Verify that no `screenrecord` is left on the device and that the files of the first two cases play
- [x] 3.3 Verify that `npx vitest run --config vitest.integration.config.ts tests/integration/screen-record.test.ts` passes on the same phone

## Workflow follow-up

- Open a pull request for this item only, naming the device and Android version it was tested on.
- Tick item 6 of issue #111 once the pull request is merged.
- Archive the change.
