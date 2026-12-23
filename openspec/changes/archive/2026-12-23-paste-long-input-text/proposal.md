# Proposal

## Why

With a session, `input_text` fails on text of more than 300 bytes that has accented letters (issue #113, the last open item). scrcpy takes at most 300 bytes per text message, so the tool falls back to ADB, and `adb shell input text` cannot type anything outside ASCII. A Spanish paragraph of 320 bytes fails while one of 290 works.

The issue suggests splitting the text into messages of 300 bytes. Measured on a Galaxy A04e, that fixes a paragraph but not a longer text: scrcpy types about 50 characters per second there, and after about 1,000 characters some are lost or arrive out of order, while the tool reports a success. Pasting the same text is complete and takes 0.2 s.

Shorter text is not safe either. In a native text field of the same phone, 290 bytes lost their last 4 to 13 characters in 5 of 6 tries, again with a success, because Android drops key presses that wait too long. `input_text` has always typed such text, so this problem is older than this change.

## What Changes

- With a session, `input_text` pastes text of more than 100 bytes through the device clipboard instead of typing it. Text of up to 100 bytes is typed as before.
- Android older than 7 cannot paste this way. There, text of up to 300 bytes is still typed and longer text still goes through ADB.
- A paste replaces what was on the device clipboard. The result message and the tool description say so.
- Long text that is plain ASCII is also pasted. Until now it went through ADB, which took 16 s for 1,000 characters on the A04e and is cut off at 30 s.
- The `android-automation` skill, `README.md` and `docs/PLAN.md` say so. The skill also stops saying that `input_text` types all punctuation: scrcpy leaves out `¿` and `¡` on the A04e.

Out of scope:

- Characters that scrcpy leaves out of a short text (`¿`, `¡`, emoji) while the tool reports a success. It is a separate problem, found during this work.
- `input_text` without a session. It keeps using ADB, with its limits.
- Checking that the text reached the field. Like the other input tools, `input_text` reports that the input was sent.

## Capabilities

### New Capabilities

- `text-input`: entering text into the focused field, whatever its length.

### Modified Capabilities

None. The requirements of `clipboard` are about `clipboard_set` and do not change.

## Impact

- Code: the `input_text` handler in `src/tools/input.ts`, a new constant and a comment in `src/utils/constants.ts`, and an optional time limit for `getDeviceProperty()` in `src/utils/adb.ts`.
- API: names, inputs and the output schema do not change. For text of more than 100 bytes the message starts with "Pasted" instead of "Typed", and above 300 bytes the source is `scrcpy` where it was `adb`.
- Behavior: the device clipboard is replaced by an `input_text` of more than 100 bytes, which did not touch it before.
- Tests: a new `tests/input-text.test.ts` and a case in `tests/integration/input.test.ts`.
- Docs: `README.md`, `docs/PLAN.md` and `skills/android-automation/SKILL.md`.
- Dependencies: none.
