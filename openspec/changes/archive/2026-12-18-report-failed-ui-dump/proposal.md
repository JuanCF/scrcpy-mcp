# Proposal

## Why

When uiautomator cannot dump the screen, `ui_dump` returns empty text and `ui_find_element` answers `count: 0`, both as successes. An agent then concludes that a visible element is not there and carries on from a wrong state (issue #110, item 2).

Reproduced on a Galaxy A04e (Android 14) in two ways: on a screen that keeps changing, and when two dumps run at the same time.

## What Changes

- `ui_dump` (both formats) and `ui_find_element` return an error when the device does not produce a complete UI hierarchy.
- The error carries what uiautomator printed, such as `ERROR: could not get idle state.`, and says what to try next.
- `count: 0` from `ui_find_element` now always means that the screen was read and nothing matched.
- A successful dump stays as it is today, including when uiautomator prints status or warning lines around it.
- The `android-automation` skill explains the difference between an error and no match.

Out of scope:

- Retrying a failed dump automatically.
- Queueing dumps that are requested at the same time. One of them can still fail, but it now says so.
- The other items of issue #110.

## Capabilities

### New Capabilities

- `ui-inspection`: reading the device's UI hierarchy and finding elements in it, including how a failed read is reported.

### Modified Capabilities

None.

## Impact

- Code: `dumpUiXml()` in `src/tools/ui.ts`, which both tools share.
- Tests: new unit tests for the two tools' handlers.
- Docs: `skills/android-automation/SKILL.md`.
- API: input and output schemas do not change. Calls that used to return an empty success now return `isError: true`, in the error format these tools already use.
- Dependencies: none.
