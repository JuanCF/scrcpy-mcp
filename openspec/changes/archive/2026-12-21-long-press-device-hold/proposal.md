# Proposal

## Why

`long_press` holds for 500 ms when no `duration` is given, whatever the device's own long-press time (issue #125). On a device whose long-press time is 500 ms or more, the press often ends as a tap: the item opens instead of showing its menu, and the tool still answers "Long pressed at ...".

Reproduced on a Galaxy A04e (Android 14, long-press time 500 ms) with a default `long_press` on the Chrome icon on the home screen: Chrome opened in 5 of 5 tries with a session and 3 of 5 without one. With the long-press time set to 1000 ms, Chrome opened in 3 of 3 tries on both paths.

## What Changes

- When no `duration` is given, `long_press` reads the device's long-press time and holds for 100 ms longer. When the setting is missing, not a positive number or cannot be read, it holds for 600 ms.
- An explicit `duration` is sent as it is. Its description says that a value at or below the device's long-press time can act as a tap.
- The result message gives the hold that was sent, so a default call says "for 600ms" on the A04e instead of "for 500ms".
- `drag_drop` and `long_press` share the code that reads the setting. The read gives up after 2 s and uses the fallback, so a slow device cannot hold up the gesture.
- The tool description, `README.md`, `docs/PLAN.md` and the `android-automation` skill say so.

Out of scope:

- Checking that the long press opened a menu or selected an item. Like the other input tools, `long_press` reports that the gesture was sent.
- Changing an explicit `duration` that is too short. The caller asked for it.

## Capabilities

### New Capabilities

- `long-press`: pressing and holding at a point on the screen long enough for the device to treat it as a long press, with and without a session.

### Modified Capabilities

None. `drag_drop` keeps its hold of the long-press time plus 300 ms, and 800 ms when the setting cannot be read; the 2 s limit on the read falls under its "cannot be read" scenario.

## Impact

- Code: the `long_press` handler and the long-press setting read in `src/tools/input.ts`. The `duration` default is removed from the schema, so an omitted value reaches the handler as `undefined`.
- Tests: a new `tests/long-press.test.ts`, and the expected settings call in `tests/drag-drop.test.ts`.
- Docs: `README.md`, `docs/PLAN.md` and `skills/android-automation/SKILL.md`.
- API: names and output schemas do not change. The input schema no longer reports a default of 500 for `duration`, and a default call takes 100 ms longer (more on a device with a longer long-press time).
- Dependencies: none.
- Implementation: already proposed in PR #128.
