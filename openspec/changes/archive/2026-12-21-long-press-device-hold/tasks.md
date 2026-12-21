# Tasks

## 1. Hold for the device's long-press time

- [x] 1.1 Bring in the work of PR #128 on top of an up-to-date `main` (merge the pull request, or check out its branch), and verify with `git log` that it includes #127
- [x] 1.2 Check `tests/long-press.test.ts`: it parses arguments through the registered `long_press` schema and, with fake timers, covers with a session a hold of 600 ms for a setting of 500 and 1100 ms for 1000; 600 ms for `null`, `0` and a failed read; without a session `input swipe ... 600` and `... 1100`; and an explicit duration of 500 sent as it is without reading the setting. Verify that it fails against `main` before the change and passes after it with `npx vitest run tests/long-press.test.ts`
- [x] 1.3 Check in `src/tools/input.ts` that the setting read is shared by `drag_drop` and `long_press`, is limited to 2 s, and that `long_press` has no schema default for `duration` and uses the same hold for the touch, the `input swipe` and the message; verify that `npx vitest run tests/drag-drop.test.ts tests/input.test.ts` passes
- [x] 1.4 Check the `long_press` and `duration` descriptions, the `long_press` rows in `README.md` and in the three tables of `docs/PLAN.md`, and the "Long press" section of `skills/android-automation/SKILL.md` against the spec; verify with `grep -n -i "long.press" README.md docs/PLAN.md skills/android-automation/SKILL.md` and `npx vitest run tests/skills.test.ts`

## 2. Check on a device

- [x] 2.1 In `tests/integration/input.test.ts`, add a `long_press` case without a duration that checks the message gives a hold longer than the device's `long_press_timeout`, and keep the case with an explicit duration; verify that `npx vitest run --config vitest.integration.config.ts tests/integration/input.test.ts` passes on the Galaxy A04e after `npm run build`
- [x] 2.2 Verify that `npm run lint`, `npx tsc --noEmit`, `npm run build` and `npm run test` pass
- [x] 2.3 On the Galaxy A04e (Android 14, needs to be connected), with the built server, call `long_press` without a duration on a home screen icon five times with a session and five times without; verify that the icon's menu opens each time and the app does not start
- [x] 2.4 On the same phone, set `long_press_timeout` to 1000, repeat 2.3 three times on each path, and restore the setting to 500; verify that the menu opened each time, the message says 1100 ms, and `settings get secure long_press_timeout` says 500
- [x] 2.5 On the same phone, with a session, call `drag_drop` without a duration from a home screen icon to an empty cell; verify that the icon moved, then put it back

## Workflow follow-up

- Merge PR #128, naming in a review comment the device, Android version and results of 2.3 and 2.4.
- Close issue #125 once the pull request is merged.
- Archive the change, which creates `openspec/specs/long-press/spec.md`.
