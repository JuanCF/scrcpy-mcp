# Design

## Context

See proposal.md for the motivation. With a session, `long_press` sends a touch down, waits and sends a touch up through the scrcpy control socket. Without one it runs `input swipe <x> <y> <x> <y> <ms>`. Both paths only hold the touch: whether it counts as a long press is decided by the app under the finger, against the secure setting `long_press_timeout`. Android's default is 400 ms, the A04e has 500 ms, and users can raise it in the accessibility settings.

`drag_drop` already reads that setting (archived change `hold-before-drag`) and holds for it plus 300 ms, with 500 ms used in place of a setting that cannot be read.

Measured on a Galaxy A04e (SM-A042M, Android 14) with scrcpy server 3.3.4, `long_press` on the Chrome icon of the home screen, without a duration:

| Long-press time | Hold sent | With a session | Without a session |
|---|---|---|---|
| 500 ms | 500 ms (before) | Chrome opened 5/5 | Chrome opened 3/5, menu 2/5 |
| 500 ms | 600 ms | menu 5/5 | menu 5/5 |
| 1000 ms | 500 ms (before) | Chrome opened 3/3 | Chrome opened 3/3 |
| 1000 ms | 1100 ms | menu 3/3 | menu 3/3 |

## Goals / Non-Goals

**Goals:**
- A default `long_press` is a long press on any long-press time the user has set.
- `drag_drop` and `long_press` read the setting the same way.

**Non-Goals:**
- Caching the setting per device. It is one short shell command per default call, and the user can change it at any time.

## Decisions

### Read the long-press time from the device
The hold is `settings get secure long_press_timeout` plus 100 ms. A hold equal to the setting was a tap in most tries, and 100 ms more was a long press in every try at 500 and 1000 ms. When the setting is missing (`null`), is not a positive number or cannot be read, 500 ms is used in its place, giving 600 ms, which covers both Android's default and the A04e.

Alternatives:
- *A larger fixed default, like 1000 ms*: works for both values measured, but is still too short for a user who sets a longer time, and makes every call slower on devices with the 400 ms default.
- *The 300 ms margin of `drag_drop`*: that margin is for a drag that must start moving right after the hold. A press on the same point does not move, and 100 ms was enough.

### Remove the schema default for `duration`
With `.default(500)` the handler cannot tell an omitted duration from an explicit 500. Without it, an omitted value reaches the handler as `undefined`, which is when the setting is read. The hold is computed once and used for the touch, the `input swipe` and the message, so the message matches what was sent.

### Keep an explicit duration
A caller may want a short hold on purpose, for example to test a tap-and-hold threshold. The value is sent as it is, and its description warns that one at or below the device's long-press time can act as a tap.

### Share the setting read with `drag_drop`, with a 2 s limit
One function reads and checks the setting and returns 500 ms when it cannot use it; each tool adds its own margin. The read gives up after 2 s instead of the 30 s default of a shell command, so a slow device delays the gesture by at most 2 s and then uses the fallback.

## Risks / Trade-offs

- [A default call costs one extra shell command, about 80 ms on the A04e] → It runs only when no duration is given; an agent that wants no read can pass a duration.
- [A device that takes longer than 2 s to answer gets 600 ms, which can be short if its setting is longer] → The same case without a limit would have waited up to 30 s; the agent can pass a longer duration.
- [Measured on one phone and launcher] → The hold follows the device's own setting, which is what Android views use to detect a long press.
