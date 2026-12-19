# Tasks

## 1. Wake the device with a session

- [x] 1.1 Start a feature branch from an up-to-date `main` and verify with `git log` that it includes #122
- [x] 1.2 Add `tests/screen-on.test.ts`, which calls the registered `screen_on` handler with adb mocked as in `tests/app-start.test.ts` and a stored session whose control socket records what is written. Cover: with a session, panel on, `WAKEUP` down and `WAKEUP` up are written in that order and adb is not called; without a session, `input keyevent KEYCODE_WAKEUP` goes through adb; a closed control socket does not give a success through scrcpy. Verify that the first case fails against the current code
- [x] 1.3 Move `keyEventViaScrcpy()` to `src/utils/scrcpy.ts` and export it, and add `KEYCODE_WAKEUP` to `src/utils/constants.ts`; verify that `npx tsc --noEmit` and `npx vitest run tests/input.test.ts` pass
- [x] 1.4 In the `screen_on` handler in `src/tools/device.ts`, send the `WAKEUP` key after the panel message, with a short comment on why the order matters; verify that `npx vitest run tests/screen-on.test.ts` passes
- [x] 1.5 In `docs/PLAN.md`, add the `WAKEUP` key to the `screen_on` row of the device tools table and to the "Screen on/off" row of the control table; verify that `grep -n "SET_DISPLAY_POWER" docs/PLAN.md` shows both

## 2. Check on a device

- [x] 2.1 In `tests/integration/z-screen-lock.test.ts`, add a case that starts a session, puts the device to sleep with `input keyevent KEYCODE_SLEEP`, waits until `dumpsys power` no longer says `mWakefulness=Awake`, calls `screen_on` and waits until it says so again. Stop the session in the cleanup. Verify that the case fails with the `WAKEUP` key removed from the handler and passes with it
- [x] 2.2 Verify that `npm run lint`, `npx tsc --noEmit`, `npm run build` and `npm run test` pass
- [x] 2.3 On the Galaxy A04e (Android 14, needs to be connected), with the built server and a session, repeat the three cases of the table in design.md that start asleep or with the panel off and use only `screen_on`: asleep; panel off and awake; panel off and asleep. Verify with `dumpsys power` and `dumpsys SurfaceFlinger` that the device is awake and the panel is on, and still on one second later
- [x] 2.4 Verify that `npx vitest run --config vitest.integration.config.ts tests/integration/z-screen-lock.test.ts tests/integration/input.test.ts` passes on the same phone

## Workflow follow-up

- Open a pull request for this item only, naming the device and Android version it was tested on.
- Tick item 5 of issue #110 once the pull request is merged.
- Archive the change.
