# Design

## Context

See proposal.md for the motivation. Two separate states decide whether the screen is usable: whether Android is awake, and whether the display panel has power. With a session, `screen_on` sends only `SET_DISPLAY_POWER`, which changes the second one.

The scrcpy server also remembers a panel that was switched off with `SET_DISPLAY_POWER`. While it does, every `WAKEUP` or `POWER` key it receives makes it switch the panel off again 200 ms later. `SET_DISPLAY_POWER` with "on" clears that. `Controller.java` does this in 2.0, 3.3.4, 4.0 and 4.1.

Measured on a Galaxy A04e (SM-A042M, Android 14) with server 3.3.4, sending the key with `key_event`. Wakefulness comes from `dumpsys power`, the panel from `dumpsys SurfaceFlinger`:

| Before | Sent through the session | Device | Panel |
|---|---|---|---|
| asleep | panel on (today's `screen_on`), 3 tries | asleep | on |
| asleep | panel on, then `WAKEUP` | awake | on |
| panel off, awake | panel on (today's `screen_on`) | awake | on |
| panel off, awake | `WAKEUP` only | awake | off |
| panel off, asleep | `WAKEUP`, then panel on | awake | **off** |
| panel off, asleep | panel on, then `WAKEUP` | awake | on |
| already on | panel on, then `WAKEUP` | awake | on |

## Goals / Non-Goals

**Goals:**
- Wake the device through the session, with no extra adb call.

**Non-Goals:**
- Reading the device state before or after the request.

## Decisions

### Send the panel message first, then the WAKEUP key
The server handles messages in the order they arrive, so the remembered "off" is cleared before the key reaches it. In the other order the panel ends up off, as the table shows.

- *Only the `WAKEUP` key*: does not undo `screen_off`.
- *`POWER` or `BACK_OR_SCREEN_ON`*: `POWER` puts a device that is awake to sleep, and `BACK_OR_SCREEN_ON` presses Back on it.
- *`input keyevent KEYCODE_WAKEUP` through adb after the panel message*: it would work, but it starts a process on the device and does not use the same ordered channel.

### Share the function that sends a key
`keyEventViaScrcpy()` is private to `src/tools/input.ts`. It moves to `src/utils/scrcpy.ts`, next to `startAppViaScrcpy()`, and is exported without changes to what it sends. A `KEYCODE_WAKEUP` constant joins the other keycodes in `src/utils/constants.ts`.

### Test the messages, then the device
The unit test stores a session with a fake control socket (`__storeSessionForTests()`) and checks what `screen_on` writes: panel on, `WAKEUP` down, `WAKEUP` up, in that order. The integration test checks on a device that it wakes up. It reads only the wakefulness, because the format of the panel state in `dumpsys SurfaceFlinger` is not stable between Android versions. The panel is checked by hand on the A04e.

## Risks / Trade-offs

- [The device needs a moment to wake up: about 0.8 s until it was seen awake on the A04e] → The path without a session also returns before the device is seen awake.
- [The session closes between the panel message and the key] → Sending throws, and the tool returns its existing error.
- [Measured on one phone and one server version] → The server code that matters is the same in the four versions read, and `WAKEUP` is the key the adb path already uses.
