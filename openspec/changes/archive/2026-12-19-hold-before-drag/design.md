# Design

## Context

See proposal.md for the motivation. With a session, `drag_drop` calls `swipeViaScrcpy()`. Without one it runs `input draganddrop <x1> <y1> <x2> <y2> <duration>` on Android 8.0 and later.

`input draganddrop` touches down, sleeps for the long-press time and then moves until `down + duration`. In the sources of Android 10 and later that end time is counted from the touch down, so the sleep uses up the duration. When the duration is shorter than the sleep there is no move at all, only a release at the end point. In the sources of Android 8.0 to 9 the duration starts after the sleep. The sleep follows the device's setting on Android 12 and later. Up to Android 11 the command runs in its own process, which does not see the setting and sleeps for the default 400 ms.

The long-press time is the secure setting `long_press_timeout`. Android's default is 400 ms, the A04e has 500 ms, and users can raise it in the accessibility settings.

Measured on a Galaxy A04e (SM-A042M, Android 14) with server 3.3.4, dragging a home screen icon 420 px up to an empty cell:

| Long-press time | Sent | Icon moved |
|---|---|---|
| 500 ms | session, today's `drag_drop`, 300 ms | 0 of 3 |
| 500 ms | session, today's `drag_drop`, 2000 ms | 0 of 3 |
| 500 ms | session, hold 400 ms, move 300 ms | 0 of 3 |
| 500 ms | session, hold 500 ms, move 300 ms | 0 of 3 |
| 500 ms | session, hold 550 ms, move 300 ms | 3 of 3 |
| 500 ms | session, hold 600 ms, move 300 ms | 3 of 3 |
| 500 ms | `input draganddrop`, 300 ms (today's default) | 0 of 3 |
| 500 ms | `input draganddrop`, 800 ms | 3 of 3 |
| 1000 ms | session, hold 600 ms, move 300 ms | 0 of 2 |
| 1000 ms | session, hold 1100 ms, move 300 ms | 2 of 2 |
| 1000 ms | `input draganddrop`, 800 ms | 0 of 2 |
| 1000 ms | `input draganddrop`, 1300 ms | 2 of 2 |
| 500 ms | session, hold 600 ms, move 100 ms | 0 of 3 |
| 500 ms | session, hold 600 ms, move 150 ms | 0 of 3 |
| 500 ms | session, hold 600 ms, move 200 ms | 3 of 3 |
| 500 ms | session, hold 650 ms, move 100 ms | 0 of 3 |
| 500 ms | session, hold 700 ms, move 100 ms | 2 of 3 |
| 500 ms | session, hold 750 ms, move 100 ms | 3 of 3 |
| 500 ms | session, hold 800 ms, move 100 ms | 5 of 5 |
| 500 ms | session, hold 700, 800 and 900 ms, move 1 ms | 0 of 11 |
| 1000 ms | session, hold 1100 ms, move 100 ms | 0 of 3 |
| 1000 ms | session, hold 1300 ms, move 100 ms | 3 of 3 |
| 1000 ms | session, hold 1300 ms, move 1 ms | 0 of 3 |

Measured on a Nokia 8 Sirocco (Android 10) with server 3.3.4, dragging a home screen icon 330 px up to an empty cell. "Sent" is the time given to `input draganddrop`:

| Long-press time | Duration | Sent | Icon moved |
|---|---|---|---|
| 400 ms | 300 ms | without a session, 300 ms (the old command) | 0 of 2 |
| 400 ms | 300 ms | without a session, 1000 ms | 8 of 8 |
| 400 ms | 100 ms | without a session, 800 ms | 6 of 6 |
| 50 ms | 100 ms | without a session, 450 ms (setting plus 300 ms, plus duration) | 0 of 3 |
| 50 ms | 100 ms | without a session, 800 ms | 6 of 6 |
| 1000 ms | 300 ms | without a session, 1000 ms (400 ms plus 300 ms, plus duration) | 0 of 2 |
| 1000 ms | 300 ms | without a session, 1600 ms | 6 of 6 |
| 400 ms | 300 ms | session | 3 of 3 |
| 1000 ms | 300 ms | session | 2 of 2 |

On that phone a drag command too short to move took the same time with the setting at 50, 400 and 1000 ms (medians of 925, 928 and 922 ms), so its hold does not follow the setting.

Limit: a near-instant move does not drag however long the hold is. A 1 ms move failed every time, and durations between 1 and 100 ms were not measured. The tool does not impose a minimum duration.

## Goals / Non-Goals

**Goals:**
- One hold time, computed in one place, for both paths.

**Non-Goals:**
- A parameter for the hold time. The device already says what it needs.

## Decisions

### Read the long-press time from the device
The hold is `settings get secure long_press_timeout` plus 300 ms. A 100 ms margin worked with a 300 ms move but not a 100 ms move: with the setting at 500 ms, holds of 600 and 650 ms failed, 700 ms was inconsistent, and 750 and 800 ms succeeded. With the setting at 1000 ms, an 1100 ms hold failed and 1300 ms succeeded. The 300 ms margin leaves room for the short move. When the setting is missing (`null`), is not a positive number or cannot be read, 500 ms is used in its place, giving an 800 ms hold, which covers both defaults above. A failed read does not fail the drag.

The setting is read on every call. It costs one adb call, in a gesture that already takes close to a second.

- *A fixed 600 ms, as the issue suggests*: fails when the setting is longer, as the table shows.
- *A fixed hold longer than any setting*: slows every drag down for a rare case.
- *Keeping the value with the session*: the setting can change while a session is open, and the path without one needs the read anyway.

### Give the swipe function an optional hold
`swipeViaScrcpy()` takes a hold time that defaults to 0 and waits that much longer after touching down. `drag_drop` passes the hold; `swipe` does not, so what it sends stays the same.

- *A separate drag function*: repeats the interpolation for one extra wait.

### Pass hold plus duration to `input draganddrop`
This leaves time to move after the sleep on Android 10 and later, which count it. The move then lasts 300 ms longer than `duration` on Android 12 and later, because the command sleeps for the setting alone and the margin goes to the move. Android 8.0 to 9 move for hold plus duration, which is slower but still a drag.

On Android 8.0 to 11 the hold passed is at least 400 ms plus the margin, because the command sleeps for 400 ms even when the setting is shorter. A longer setting is still used: with 1000 ms, a gesture computed from 400 ms did not move the icon, and one computed from the setting did.

- *Passing only `duration` on Android 8.0 to 9*: gives the exact time, but starts a short move as soon as the sleep ends. With a session, moving that soon after the long-press time did not pick the icon up, and there is no such device to test on.
- *Sending the touches one by one with `input motionevent`*: starts a process for each event, and older versions do not have it.

### Test the messages, then the device
The unit test stores a session with a fake control socket, as `tests/screen-on.test.ts` does, and uses fake timers to check when each touch is written. Whether an icon moves depends on the launcher and its layout, so that is checked by hand on the A04e and not in the integration suite.

The `drag_drop` integration case now really drags whatever is under its coordinates, which could be an icon on the home screen. It opens Settings first, where a list row cannot be moved.

## Risks / Trade-offs

- [Callers see a longer call for the same `duration`] → The description says that the hold is added. A shorter call did not drag.
- [On Android 8.0 to 11, `input` sleeps for 400 ms whatever the setting says. An app that follows a longer setting may still not pick the item up without a session] → The home screen of an Android 10 phone did, with the setting at 1000 ms. Android 8, 9 and 11 were not tested. The session path does not depend on it.
- [With `input draganddrop` on Android 10 and later the first move jumps part of the way, because the position is computed from the touch down] → It dropped the icon in the right cell in every try that left time to move.
- [The session closes during the hold] → Sending throws and the tool falls back to adb, as it does today.
- [Measured on two phones and their launchers] → The hold follows the device's own setting, which is what Android views use to detect a long press.
