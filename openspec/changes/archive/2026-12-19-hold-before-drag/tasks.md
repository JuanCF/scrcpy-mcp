# Tasks

## 1. Hold before dragging

- [x] 1.1 Start a feature branch from an up-to-date `main` and verify with `git log` that it includes #123
- [x] 1.2 Add `tests/drag-drop.test.ts`, which calls the registered `drag_drop` and `swipe` handlers with adb mocked and a stored session as in `tests/screen-on.test.ts`, and fake timers. Cover with a session: nothing but the touch down is written until 800 ms after it when the setting is 500, and until 1300 ms when it is 1000; the moves follow and the release is at the end point in frame coordinates; a setting of `null`, one that is not a positive number and a failed read all hold for 800 ms; a duration of 100 still holds and moves; `swipe` writes its first move after one step and does not read the setting. Cover without a session: `input draganddrop` gets 1100 for the default duration and a setting of 500; on SDK 25 the swipe fallback is sent with the duration unchanged. Verify that the hold and `draganddrop` cases fail against the current code
- [x] 1.3 In `src/tools/input.ts`, add a function that returns the hold time (setting plus 300 ms, 500 ms in place of a setting that cannot be used), give `swipeViaScrcpy()` an optional hold, and use both in the `drag_drop` handler, with a short comment on why `input draganddrop` gets hold plus duration; verify that `npx vitest run tests/drag-drop.test.ts tests/input.test.ts` passes
- [x] 1.4 Say in the `drag_drop` description that it holds for the device's long-press time before moving, and in the one for its `duration` that this is the time spent moving, with the hold added; verify that `npx tsc --noEmit` passes and `npx vitest run tests/skills.test.ts` still does
- [x] 1.5 Update the `drag_drop` row in `README.md`, and in `docs/PLAN.md` the `drag_drop` rows of the input tools and ADB fallback tables plus a new "Drag and drop" row (DOWN, hold, MOVE..., UP) next to "Long press" in the control table; verify with `grep -n -i "drag" README.md docs/PLAN.md`

## 2. Check on a device

- [x] 2.1 In `tests/integration/input.test.ts`, open Settings with `app_start` before the `drag_drop` case, so that it cannot move a home screen icon; verify that `npx vitest run --config vitest.integration.config.ts tests/integration/input.test.ts` passes on the Galaxy A04e after `npm run build`
- [x] 2.2 Verify that `npm run lint`, `npx tsc --noEmit`, `npm run build` and `npm run test` pass
- [x] 2.3 On the Galaxy A04e (Android 14, needs to be connected), with the built server, drag a home screen icon to an empty cell with `drag_drop` at its default duration and with a duration of 100, three times each, with and without a session. Verify with `ui_find_element` that the icon is in the new cell each time, and put it back
- [x] 2.4 On the same phone, set `long_press_timeout` to 1000, repeat the default drag with and without a session, and restore the setting to 500; verify that the icon moved both times and that `settings get secure long_press_timeout` says 500
- [x] 2.5 On the same phone, with a session, `swipe` up from the same icon; verify that the app drawer opens and the icon is still in its cell

## 3. Review follow-up

- [x] 3.1 Say in the tool description, `README.md`, `docs/PLAN.md`, the proposal, the spec and the design how the path without a session differs by Android version, from the Android sources; verify that `openspec validate hold-before-drag --strict`, `npm run lint`, `npx tsc --noEmit`, `npm run build` and `npm run test` pass
- [x] 3.2 On Android 8.0 to 11, pass a hold of at least 400 ms plus the margin to `input draganddrop`, with unit tests for SDK 26, 30 and 31; verify on an Android 10 phone without a session that a home screen icon moves with the setting at 50, 400 and 1000 ms

## Workflow follow-up

- Open a pull request for this item only, naming the device and Android version it was tested on.
- Tick item 6 of issue #110 once the pull request is merged. It is the last open item, so the issue can be closed.
- Archive the change.
