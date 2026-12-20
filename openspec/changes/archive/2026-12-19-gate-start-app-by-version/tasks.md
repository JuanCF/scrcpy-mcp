# Tasks

## 1. Check the server version before START_APP

- [x] 1.1 Start a feature branch from an up-to-date `main` and verify with `git status` that it is clean
- [x] 1.2 Add a unit test that stores a session with a fake control socket, as `tests/screen-on.test.ts` does, and sets `SCRCPY_SERVER_VERSION` with the detection caches reset. Cover: with 2.7 `startAppViaScrcpy()` rejects with a message naming the version and writes nothing to the socket; with 3.0 and 4.0 it writes START_APP. Verify that the 2.7 case fails against the current code
- [x] 1.3 In `tests/app-start.test.ts`, cover `app_start` with a session when `startAppViaScrcpy` rejects: the app is launched through ADB and the source is `adb`; verify that the test passes
- [x] 1.4 In `startAppViaScrcpy()`, throw when the detected version is below 3.0, before anything is sent; verify that the tests of 1.2 pass
- [x] 1.5 Say in `docs/PLAN.md` that START_APP needs scrcpy 3.0 and that ADB is used below that, in the control message table and the `app_start` row; verify with `grep -n START_APP docs/PLAN.md`

## 2. Check the whole

- [x] 2.1 Verify that `npm run lint`, `npx tsc --noEmit`, `npm run build` and `npm run test` pass
- [x] 2.2 On the Galaxy A04e, with the built server and `SCRCPY_SERVER_PATH` and `SCRCPY_SERVER_VERSION` set to a scrcpy 2.7 server, start a session and call `app_start` for Settings. Verify that Settings is in front, the source is `adb`, and a `tap` afterwards still uses the session. Repeat with the installed 3.x server and verify that the source is `scrcpy`

## Workflow follow-up

- Open a pull request for this item only, naming the device and Android version it was tested on.
- Tick item 2 of issue #111 once the pull request is merged.
- Archive the change.
