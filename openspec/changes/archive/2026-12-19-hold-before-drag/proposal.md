# Proposal

## Why

`drag_drop` answers "Dragged from ... to ..." without dragging anything (issue #110, item 6). With a session it sends a plain swipe, which starts moving about 16 ms after touching down, so the item is never picked up. Without a session it fails too at its default duration: Android counts the long-press hold as part of the duration, so no time is left to move.

Reproduced on a Galaxy A04e (Android 14) by dragging a home screen icon to an empty cell. With a session, six out of six tries opened the app drawer instead. Without one, three out of three tries at the default duration left the icon in place with its long-press menu open.

## What Changes

- `drag_drop` holds still at the start point until the device's own long-press time has passed, and then moves. Without a session the device's own drag command does the hold: it follows that setting on Android 12 and later, and holds for 400 ms on Android 8.0 to 11.
- `duration` is the time spent moving. The hold is added to it, so a call takes longer than before: about 1.1 s instead of 0.3 s by default on the A04e. Without a session the move itself also takes longer than `duration`.
- The tool description, `README.md` and `docs/PLAN.md` say so.

Out of scope:

- Android 7.1 and older without a session. They have no drag command, and the tool keeps sending a swipe and saying "(swipe fallback)".
- Checking that the item was picked up or dropped. Like the other input tools, `drag_drop` reports that the gesture was sent.
- Pausing over the target before letting go, or over the edge of the screen to change page.
- `long_press`, whose default of 500 ms is also too short on the A04e. It needs its own issue.

## Capabilities

### New Capabilities

- `drag-drop`: picking up an item on the screen and dropping it at another point, with and without a session.

### Modified Capabilities

None.

## Impact

- Code: the `drag_drop` handler and the function that sends a swipe through the session, both in `src/tools/input.ts`.
- Tests: a new `tests/drag-drop.test.ts`, and the `drag_drop` case in `tests/integration/input.test.ts`.
- Docs: `README.md` and `docs/PLAN.md`.
- API: names, schemas and messages do not change. The meaning of `duration` becomes explicit.
- Dependencies: none.
