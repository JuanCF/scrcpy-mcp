---
name: android-automation
description: How to drive an Android device reliably with the scrcpy-mcp tools (tap, swipe, input_text, ui_find_element, screenshot, app_start and the rest). Use before a multi-step task on a device; covers coordinates, finding elements, typing non-ASCII text, scrolling and the session.
---

# Driving Android with scrcpy-mcp

## Start a session first

Call `start_session` before a task of more than a step or two. With a session, screenshots and input go through scrcpy and are much faster than ADB, and some tools only work fully with one:

- `input_text` types accented letters and apostrophes only with a session (see Typing text)
- `clipboard_set` with `paste: true` needs a session, as does `clipboard_set` itself on stock Android 10 and later; an error from `clipboard_set` means the text was not set. `clipboard_get` is also more likely to succeed with a session
- `rotate_device`, `expand_notifications`, `expand_settings`, `collapse_panels`

The device allows one screen encoder at a time. `start_video_stream` reuses the session (starting one if needed) and serves it as MJPEG; never start a second scrcpy client or viewer against the same device. Call `stop_session` when done.

Options left out of `start_session` keep the running session's values; defaults apply only to a new session. A changed option cannot restart a session while its audio is being recorded, streamed or captured: let the current audio use finish, or stop it with the matching audio stop tool. `stop_session` followed by `start_session` gives a new session with the defaults.

## Coordinates: use ui_find_element, not the screenshot

`tap`, `swipe`, `long_press`, `drag_drop` and `scroll` take **native display coordinates**, the same space as the `bounds`, `tapX` and `tapY` that `ui_dump` and `ui_find_element` return. Pass them straight through; the tools do any scaling themselves.

```
el = ui_find_element({ resourceId: "com.android.chrome:id/url_bar" })
tap({ x: el.elements[0].tapX, y: el.elements[0].tapY })
```

`screenshot` returns a **downscaled** image (for example 576×1024 for a 1440×2560 screen). Use it to see what is on screen, never as a source of tap coordinates: a pixel read off it lands in the wrong place.

After an input, `screenshot` (with a session) waits for the screen to settle: no need to sleep before it.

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
- Ids and class names from `ui_dump` work as they are in `ui_find_element`. On web pages and complex apps the dump is long; `ui_find_element` with a precise criterion is cheaper.

An error from `ui_dump` or `ui_find_element` means the screen could not be read, not that the element is missing. Retry once the screen settles, do not run two dumps at once (including `ui_dump` and `ui_find_element` in parallel), or use `screenshot` to inspect the screen instead. Only a successful `ui_find_element` with `count: 0` means that nothing matched.

## Typing text

Tap the field first so it has focus, then `input_text`. With a session, `input_text` types up to 100 bytes of text (an accented letter counts as two), accented letters included, though `¿` and `¡` may be left out. Longer text is pasted whole, which **replaces the device clipboard** (Android 6 and older cannot paste: up to 300 bytes are typed, and longer text goes through ADB). Without a session it falls back to `adb shell input text`, which **fails on non-ASCII characters** (`ñ`, `é`, `¿`...) and mangles apostrophes, so start a session before typing anything but plain ASCII.

Paste a short text that has `¿`, `¡` or emoji instead of typing it; this also needs the session:

```
clipboard_set({ text: "¿Qué tal, mamá? 👋", paste: true })
```

A paste goes in at the cursor and keeps what is in the field. If part of the text is already there, delete that part first (`DELETE` once per character), and leave any text that was there before.

Read the field back (`ui_find_element` on its `resourceId`, or a `screenshot`) to confirm what was entered: the tools report that the text was sent, not that it arrived, and some apps block pasting. In such an app, send the text in calls of up to 100 bytes and check that each piece has arrived before sending the next: a call returns before the app has handled the keys, so quick calls pile up and characters are lost.

Do not send `clipboard_set`, `clipboard_get` or long `input_text` calls in parallel: they share one clipboard, so a paste could enter the wrong text.

To send or submit, `key_event({ keycode: "ENTER" })` is more reliable than tapping a small send button.

Within a field, `MOVE_HOME`/`MOVE_END` jump to its start or end and `DELETE`/`FORWARD_DEL` erase; `key_event` also takes Android's `KEYCODE_` names and keycode numbers.

## Long press

Omit `duration` for a regular long press: `long_press` reads the device's long-press timeout and holds for that plus 100 ms. An explicit `duration` is sent as-is, and a value at or below the device's long-press timeout can act as a tap instead of opening a context menu.

## Scrolling

`scroll` counts mouse-wheel notches: `dy: 1` is one notch down and `dy: 5` is five (with scrcpy older than 3.3.1, a session sends at most one per call). How far a notch goes depends on the page: in Settings on a Galaxy A04e, about a quarter of the screen on the home page but under a tenth in the app list. Start with 1, and keep each step shorter than the screen so nothing is skipped. Some apps' feeds react much less to the wheel; if a `scroll` leaves the content where it was, use `swipe`:

```
swipe({ x1: 720, y1: 1800, x2: 720, y2: 800, duration: 400 })   // reveals content below
```

A finger moving up (y1 > y2) reveals content below. Keep swipes inside the scrollable area and moderate in length: long, fast swipes fling past the target and can collapse toolbars.

## Apps

- `app_start` brings an app to the front and **reuses its existing task**: you usually land wherever it was left (a few apps, Settings among them, return to their start screen anyway).
- Prefix the package with `+` (`"+com.android.settings"`) for a clean start: the app is force-stopped and opens in a fresh task, on its start screen, with nothing left over from before.
- If `app_start` reports no launchable activity, the package name is wrong or the package has no screen to open. Use `app_list` to find the right installed package name.
- A plain launch can land on a screen of another app that was opened from this one earlier. If `app_current` names another package after a launch, launch again with `+` or press `BACK`.
- A tap inside one app can open another (a Settings row that opens the vendor's account app, a link that opens the browser). `app_current` tells you which app is in front: check it after such a tap, a launch, or a `BACK` that may have left the app.
- `HOME` then `app_start` is a dependable way back to a known state when navigation gets confusing.

## Verify, don't assume

A tool reporting success means the command was sent, not that the screen changed as intended. After a meaningful step, confirm it, choosing the cheapest check that answers the question: `ui_find_element` (about 50 tokens) shows whether an element appeared or its text changed, `app_current` which app is in front, `ui_dump` attributes such as a switch's `checked`. Take a `screenshot` (about 630 tokens at the default size) for what only an image shows, such as layout, images and colours; `screenshot({ maxSize: 640 })` (about 250) is enough to see whether a screen changed. Every image stays in the conversation, so each one also makes later steps cost more.

For notes on system screens (launcher, quick settings, Settings, Chrome, recents), read [references/system-ui.md](references/system-ui.md).
