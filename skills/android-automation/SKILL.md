---
name: android-automation
description: How to drive an Android device reliably with the scrcpy-mcp tools (tap, swipe, input_text, ui_find_element, screenshot, app_start and the rest). Use before a multi-step task on a device; covers coordinates, finding elements, typing non-ASCII text, scrolling and the session.
---

# Driving Android with scrcpy-mcp

## Start a session first

Call `start_session` before a task of more than a step or two. With a session, screenshots and input go through scrcpy and are much faster than ADB, and some tools only work fully with one:

- `input_text` types accented letters and apostrophes only with a session (see Typing text)
- `clipboard_set` with `paste: true` (without a session the clipboard is set but nothing is pasted); `clipboard_get` is also more likely to succeed
- `rotate_device`, `expand_notifications`, `expand_settings`, `collapse_panels`

The device allows one screen encoder at a time. `start_video_stream` reuses the session (starting one if needed) and serves it as MJPEG; never start a second scrcpy client or viewer against the same device. Call `stop_session` when done.

## Coordinates: use ui_find_element, not the screenshot

`tap`, `swipe`, `long_press`, `drag_drop` and `scroll` take **native display coordinates**, the same space as the `bounds`, `tapX` and `tapY` that `ui_dump` and `ui_find_element` return. Pass them straight through; the tools do any scaling themselves.

```
el = ui_find_element({ resourceId: "com.android.chrome:id/url_bar" })
tap({ x: el.elements[0].tapX, y: el.elements[0].tapY })
```

`screenshot` returns a **downscaled** image (for example 576×1024 for a 1440×2560 screen). Use it to see what is on screen, never as a source of tap coordinates: a pixel read off it lands in the wrong place.

After an input, `screenshot` (with a session) waits for the screen to settle, up to 2 s over USB and 3 s over Wi-Fi, so you do not need to sleep between an action and the screenshot that checks it.

After `rotate_device`, coordinates follow the new orientation: dump again rather than reusing old ones. Some screens, often the home screen, are locked to portrait; `rotate_device` then says the screen did not turn.

## Finding elements

`ui_find_element` combines its criteria with AND:

| Criterion | Match |
|-----------|-------|
| `text` | substring, case-insensitive |
| `contentDesc` | substring, case-insensitive |
| `resourceId` | exact, case-sensitive (full id, e.g. `com.android.settings:id/title`) |
| `className` | exact, case-sensitive: full (`android.widget.Switch`) or simple (`Switch`) name |

- **Prefer `resourceId` and `className`.** `text` and `contentDesc` are translated: the same button reads differently on a device in another language. When you must match a label, `ui_dump` first to see the real string on this device.
- **Cards and list rows often have no `text`.** In search results, feeds and thumbnails the clickable wrapper carries its label in `contentDesc`, while the visible text sits in a child. If `text` finds nothing you can see on screen, retry with `contentDesc`.
- **Search with short lowercase ASCII substrings** (`"bater"` rather than `"Batería"`); accented characters can be encoded differently in the dump.
- **Skip elements with zero height.** Off-screen and scrolled-away elements report bounds like `[0,0][0,0]`.
- **Text fields are not always `android.widget.EditText`** (search boxes are often `AutoCompleteTextView`). Find a field by its `resourceId`, or look for the `focused` flag in `ui_dump` after tapping it.
- **The on-screen keyboard is not in the dump.** Dismiss it with `key_event({ keycode: "BACK" })` or submit with `key_event({ keycode: "ENTER" })`; do not look for its keys.
- `ui_dump` lists one element per line: class, "text", desc=, id=, bounds, and the flags that are true (clickable, scrollable, checked, focused...). Ids and class names from it work as they are in `ui_find_element`. On web pages and complex apps it is still long; `ui_find_element` with a precise criterion is cheaper.

## Typing text

Tap the field first so it has focus, then `input_text`. With a session, `input_text` types accented letters and punctuation as they are. Without one it falls back to `adb shell input text`, which **fails on non-ASCII characters** (`ñ`, `é`, `¿`...) and mangles apostrophes, so start a session before typing anything but plain ASCII.

If some text still does not arrive (emoji, for one), paste it instead; this also needs the session:

```
clipboard_set({ text: "¿Qué tal, mamá? 👋", paste: true })
```

Read the field back (`ui_find_element` on its `resourceId`, or a `screenshot`) to confirm what was typed.

To send or submit, `key_event({ keycode: "ENTER" })` is more reliable than tapping a small send button.

Key names `key_event` accepts include `HOME`, `BACK`, `ENTER`, `DELETE`, `FORWARD_DEL`, `MOVE_HOME`, `MOVE_END`, `ESCAPE`, `SPACE`, `TAB`, `MENU`, `APP_SWITCH`, `POWER`, `WAKEUP`, `SLEEP`, `VOLUME_UP`, `VOLUME_DOWN`, `DPAD_UP`/`DOWN`/`LEFT`/`RIGHT`/`CENTER`, `MEDIA_PLAY_PAUSE`, `MEDIA_NEXT`, `MEDIA_PREVIOUS`, `CAMERA`, `CALL`, `END_CALL`, `BRIGHTNESS_UP`, `BRIGHTNESS_DOWN`; Android's `KEYCODE_` prefix is optional, and any Android keycode number also works.

## Scrolling

`scroll` sends one mouse-wheel notch (`dy` from -1 to 1): in a standard list such as Settings that moves about a quarter of the screen, so a few calls page through it. Some apps' feeds react much less to the wheel; if a `scroll` leaves the content where it was, use `swipe`:

```
swipe({ x1: 720, y1: 1800, x2: 720, y2: 800, duration: 400 })   // reveals content below
```

A finger moving up (y1 > y2) reveals content below. Keep swipes inside the scrollable area and moderate in length: long, fast swipes fling past the target and can collapse toolbars.

## Apps

- `app_start` brings an app to the front and **reuses its existing task**: you usually land wherever it was left (a few apps, Settings among them, return to their start screen anyway).
- Prefix the package with `+` (`"+com.android.settings"`) for a clean start: the app is force-stopped and opens in a fresh task, on its start screen, with nothing left over from before.
- A plain launch can land on a screen of another app that was opened from this one earlier. If `app_current` names another package after a launch, launch again with `+` or press `BACK`.
- A tap inside one app can open another (a Settings row that opens the vendor's account app, a link that opens the browser). `app_current` after the tap tells you where you are.
- `app_current` tells you which app and activity are in front; check it after a launch or a `BACK` that may have left the app.
- `HOME` then `app_start` is a dependable way back to a known state when navigation gets confusing.

## Verify, don't assume

A tool reporting success means the command was sent, not that the screen changed as intended. After a meaningful step, confirm it, choosing the cheapest check that answers the question: `ui_find_element` (about 50 tokens) shows whether an element appeared or its text changed, `app_current` which app is in front, `ui_dump` attributes such as a switch's `checked`. Take a `screenshot` (about 630 tokens at the default size) for what only an image shows, such as layout, images and colours; `screenshot({ maxSize: 640 })` (about 250) is enough to see whether a screen changed. Every image stays in the conversation, so each one also makes later steps cost more.

For notes on system screens (launcher, quick settings, Settings, Chrome, recents), read [references/system-ui.md](references/system-ui.md).
