# Tasks

## 1. Paste long text

- [x] 1.1 Start a feature branch from an up-to-date `main` and verify with `git status` that only this change's files are new
- [x] 1.2 Add `tests/input-text.test.ts`, with a stored session and a fake control socket as in `tests/long-press.test.ts`: 100 bytes are sent as one `INJECT_TEXT`; 101 bytes, 102 bytes in 51 characters, 3,000 accented bytes and 1,000 ASCII characters are each sent as one `SET_CLIPBOARD` with the paste flag and the whole text; on Android 6, 200 accented bytes are sent as one `INJECT_TEXT` and 400 ASCII characters go through ADB; a closed control socket goes through ADB; an ADB failure gives an error; and the message mentions the clipboard only after a paste. Verify that the paste cases fail before the change
- [x] 1.3 In `src/utils/constants.ts`, add `TEXT_PASTE_THRESHOLD` (100 bytes) and keep `TEXT_MAX_LENGTH` at 300. In `src/tools/input.ts`, paste text above the threshold with `setClipboardViaScrcpy()` after checking the Android version, as design.md says, and give the message for a paste. Verify that 1.2 and `npx vitest run tests/input.test.ts tests/scrcpy-protocol.test.ts` pass
- [x] 1.4 Say in the `input_text` description that with a session text of more than 100 bytes is pasted and replaces the device clipboard, and correct the comment of `TEXT_MAX_LENGTH`, which says to split into several calls; verify by reading them against the spec
- [x] 1.5 Update the `input_text` rows of `README.md` and `docs/PLAN.md`, and "Typing text" in `skills/android-automation/SKILL.md`: text above 100 bytes is pasted, `¿` and `¡` may be left out of short text, read the field back, do not send clipboard and long text calls in parallel, and in an app that blocks pasting send calls of up to 100 bytes and check that each piece has arrived before the next. Verify with `grep -n "input_text" README.md docs/PLAN.md skills/android-automation/SKILL.md` and `npx vitest run tests/skills.test.ts`
- [x] 1.6 Limit the read of the Android version to 2 s and paste when it fails, as design.md says; verify with a case in `tests/input-text.test.ts` that fails before the change
- [x] 1.7 Refuse text of more than 262,130 bytes with a session, as design.md says; verify with cases in `tests/input-text.test.ts` for the longest text that is pasted and for one byte more, which sends nothing

## 2. Check the whole

- [x] 2.1 In `tests/integration/input.test.ts`, add a case that starts a session, enters more than 100 accented bytes with the launcher in focus, and checks the source and the message; verify that the file passes on the Galaxy A04e after `npm run build`
- [x] 2.2 Verify that `npm run lint`, `npx tsc --noEmit`, `npm run build` and `npm run test` pass
- [x] 2.3 On the Galaxy A04e, with the built server and a session, call `input_text` in a native text field with exactly 100 bytes of accented text, at least 5 times, and with 101 bytes; and in a multi-line field on a web page and in the native field with 320 and 3,000 bytes and with text of several lines with `¿`, `¡` and an emoji. Read each field back and verify that it holds exactly the text, except for the `¿` and `¡` that scrcpy leaves out of the 100 bytes
- [x] 2.4 On the same phone, set the clipboard to a known text, call `input_text` with 100 bytes and verify with `clipboard_get` that the clipboard did not change

## Workflow follow-up

- With the user's approval, push the branch and open a pull request that says "Closes #113", since this is its last open item.
- Tick the `input_text` item of issue #113 once the pull request is merged.
- Archive the change, which creates `openspec/specs/text-input/spec.md`.
