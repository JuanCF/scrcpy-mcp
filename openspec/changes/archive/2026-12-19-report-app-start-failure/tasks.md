# Tasks

## 1. Look up what can be launched

- [x] 1.1 Start a feature branch from an up-to-date `main` and verify with `git log` that it includes #118
- [x] 1.2 In `tests/apps.test.ts`, replace the `launcherComponent` tests with tests for parsing `query-activities` output, using the outputs in design.md: one activity, several activities (the first is used), an inner class name with `$`, `No activities found`, and unrecognized output; also cover the category in `amStartCommand`; verify that they fail against the current code
- [x] 1.3 In `src/tools/apps.ts`, replace the `resolve-activity` lookup with the one in design.md (three categories, stopping at the first match, "nothing to launch" kept apart from "could not check"), and pass the category found to `amStartCommand`; verify that `npx vitest run tests/apps.test.ts` passes

## 2. Report failed launches

- [x] 2.1 In `tests/app-start.test.ts`, update the adb mock to `query-activities` and add one test per scenario in `specs/app-launch/spec.md`, plus one that checks that the ADB fallback after a scrcpy failure does not repeat the lookup; verify that the session scenarios for packages that cannot be launched fail against the current handler
- [x] 2.2 In the `app_start` handler, run the lookup before START_APP, return the error described in the spec when there is nothing to launch, and reuse the activity found in the ADB path; verify that `npx vitest run tests/app-start.test.ts tests/apps.test.ts` passes
- [x] 2.3 Add to the Apps section of `skills/android-automation/SKILL.md` that an `app_start` error about no launchable activity means that the package name is wrong or the package has no screen to open, and that `app_list` gives the right name; verify that `npx vitest run tests/skills.test.ts` passes
- [x] 2.4 In `tests/integration/apps.test.ts`, add a misspelled package as an error case with and without a session, and correct the comments that still say the ADB path uses monkey; verify that `npx vitest run --config vitest.integration.config.ts tests/integration/apps.test.ts` passes on the Galaxy A04e after `npm run build`

## 3. Integration checks

- [x] 3.1 Verify that `npm run lint`, `npx tsc --noEmit`, `npm run build` and `npm run test` pass
- [x] 3.2 On the Galaxy A04e, call the built server's `app_start` for the five packages in design.md's table, with and without a session, and verify that the two that cannot be launched return an error and the other three reach the foreground; repeat with a `+` prefix for `com.samsung.android.lool` and `com.android.traceur`

## Workflow follow-up

- Open a pull request for this item only, naming the device and Android version it was tested on.
- Tick item 3 of issue #110 once the pull request is merged.
- Archive the change.
