# Tasks

## 1. Report failed dumps

- [x] 1.1 Start a feature branch from an up-to-date `main` (it must include #117) and verify with `git log` that it does
- [x] 1.2 Add `tests/ui-dump.test.ts`, calling the registered `ui_dump` and `ui_find_element` handlers with adb mocked (as `tests/app-start.test.ts` does), with one test per scenario in `specs/ui-inspection/spec.md`, using the outputs captured in design.md; verify that the failure scenarios fail against the current code
- [x] 1.3 Change `dumpUiXml()` in `src/tools/ui.ts` to the command in design.md, return only the complete hierarchy document, and throw the described error when there is none; verify that `npx vitest run tests/ui-dump.test.ts tests/ui.test.ts` passes
- [x] 1.4 Add to `skills/android-automation/SKILL.md` that an error from `ui_dump` or `ui_find_element` means the screen could not be read, not that the element is missing, and what to do then (retry once the screen settles, do not run two dumps at once, or use `screenshot`); verify that `npx vitest run tests/skills.test.ts` passes

## 2. Integration checks

- [x] 2.1 Verify that `npm run lint`, `npx tsc --noEmit`, `npm run build` and `npm run test` pass
- [x] 2.2 On the Galaxy A04e, verify that `npx vitest run --config vitest.integration.config.ts tests/integration/ui.test.ts` passes
- [x] 2.3 On the Galaxy A04e, call the built server's `ui_dump` and `ui_find_element` while the notification panel opens and closes in a loop, and verify that each returns an error containing "could not get idle state"; then make two calls at the same time on a still screen and verify that any call without a hierarchy returns an error

## Workflow follow-up

- Open a pull request for this item only, naming the device and Android version it was tested on.
- Tick item 2 of issue #110 once the pull request is merged.
- Archive the change.
