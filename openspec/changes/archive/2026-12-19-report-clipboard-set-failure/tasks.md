# Tasks

## 1. Report text that was not set

- [x] 1.1 Start a feature branch from an up-to-date `main` and verify with `git log` that it includes #120
- [x] 1.2 Add `tests/clipboard-set.test.ts`, which calls the registered `clipboard_set` handler with adb and the session mocked as in `tests/app-start.test.ts`, with one test per scenario in `specs/clipboard/spec.md` using the outputs in design.md, plus one that checks that a failed adb command does not put the base64 text in the error or the log; verify that the false-success scenarios fail against the current code
- [x] 1.3 In `src/tools/clipboard.ts`, make `setClipboardViaAdb()` decide from the device's answer and return the reason for a failure, as described in design.md, and use that reason in the handler's error; verify that `npx vitest run tests/clipboard-set.test.ts tests/clipboard.test.ts` passes

## 2. Say that a session is needed

- [x] 2.1 In the `clipboard_set` description, say that stock Android 10 and later needs an active session; verify that the description shows it in `npm run inspect`
- [x] 2.2 In `skills/android-automation/SKILL.md`, replace the statement that the clipboard is set without a session, and say that an error from `clipboard_set` means that the text was not set; verify that `npx vitest run tests/skills.test.ts` passes
- [x] 2.3 Update the `clipboard_set` row and the Android 10+ troubleshooting entry in `README.md`, and the ADB fallback table in `docs/PLAN.md`; verify that `grep -rn "clipboard_set" README.md docs skills` shows no text that says it works without a session on stock Android 10 and later

## 3. Integration checks

- [x] 3.1 Verify that `npm run lint`, `npx tsc --noEmit`, `npm run build` and `npm run test` pass
- [x] 3.2 On the Galaxy A04e (Android 14, needs to be connected), run `cmd clipboard set` through `adb shell` and record its stdout, stderr and exit status. Then, with the built server: set a first text with a session, stop the session, set a second text and verify that the result is an error, start a session again and verify that `clipboard_get` still returns the first text. If the command does work on this phone, verify instead that the result is a success and that `clipboard_get` returns the second text
- [x] 3.3 Verify that `npx vitest run --config vitest.integration.config.ts tests/integration/clipboard.test.ts` passes on the same phone

## Workflow follow-up

- Open a pull request for this item only, naming the device and Android version it was tested on.
- Tick item 4 of issue #110 once the pull request is merged.
- Archive the change.
