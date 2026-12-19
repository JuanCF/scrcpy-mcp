# Proposal

## Why

Without a scrcpy session, `clipboard_set` answers "Clipboard set" when nothing was set, because it only looks at the exit code of the adb command. An agent then pastes old text, or tells the user that the text is ready to paste (issue #110, item 4).

This is the normal result on stock Android 10 and later, not a rare one: the clipboard service has no shell command in any of the releases checked (Android 10 to 16), so `cmd clipboard set` prints an error, exits with 0 and sets nothing. On older versions the tool sends a broadcast that only the Clipper app answers, and reports success without that app too.

## What Changes

- Without a session, `clipboard_set` returns an error when the device's answer shows that the clipboard was not set.
- The error includes what the device answered, when it answered something, and tells the agent to start a session.
- The tool description, the README and the bundled skill say that `clipboard_set` needs a session on stock Android 10 and later. The skill now says the opposite: "without a session the clipboard is set but nothing is pasted".

Out of scope:

- `clipboard_set` with a session. scrcpy acknowledges the request even when Android refused the text, so its answer cannot confirm a success.
- A new way to set the clipboard without a session, or starting a session automatically.
- `clipboard_get`, which already reports this failure (#63).
- The other items of issue #110.

## Capabilities

### New Capabilities

- `clipboard`: putting text on the device clipboard and reporting whether it got there.

### Modified Capabilities

None.

## Impact

- Code: the ADB path and the error message of `clipboard_set` in `src/tools/clipboard.ts`.
- Tests: a new `tests/clipboard-set.test.ts`.
- Docs: `README.md`, `docs/PLAN.md` and `skills/android-automation/SKILL.md`.
- API: input and output schemas do not change. Calls that used to return a false success now return `isError: true`, in the error format the tool already uses.
- Dependencies: none.
