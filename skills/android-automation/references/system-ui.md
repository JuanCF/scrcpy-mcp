# System screens

Notes on screens most tasks pass through. Layouts and resource ids vary by manufacturer and Android version: treat ids here as likely candidates and confirm them with `ui_find_element` or `ui_dump` on the device at hand. Labels are translated; discover them on the device.

## Launcher

- The app drawer usually opens with a swipe up from the lower part of the home screen; tapping an "all apps" icon is less reliable.
- App icons carry the app name in both `text` and `contentDesc`. Apps can sit inside folders (on Samsung, Chrome is often in a "Google" folder), so not finding an icon does not mean the app is missing.
- Home screens are often locked to portrait.
- To open an app, `app_start` with its package name is faster and more reliable than finding its icon. `app_list` lists installed packages.

## Recents

- `key_event({ keycode: "APP_SWITCH" })` opens the recents overview; tap a preview to switch to that app, `BACK` to return.

## Quick settings and notifications

- `expand_settings` opens quick settings, `expand_notifications` the notification shade, `collapse_panels` closes both. All three need a session.
- How tiles appear depends on the vendor. On stock Android, toggle tiles are usually `android.widget.Switch` with `checkable` and `checked`. On Samsung One UI the clickable tile is a plain `ViewGroup` whose `contentDesc` carries the state (`Bluetooth,Off,Button`), with the label in a separate, non-clickable `TextView` (`com.android.systemui:id/tile_label`). Either way the state is in `checked` (the `checked` flag in `ui_dump`; `ui_find_element` does not return it) or in `contentDesc`, not in a label you can rely on across languages; find the tile by `contentDesc` and tap the clickable element.
- The brightness slider is a SeekBar, commonly `com.android.systemui:id/slider`.
- Tiles span several pages; swipe horizontally on the tile area to change page.
- These panels belong to `com.android.systemui`, not to the app underneath.

## Settings

- Package `com.android.settings`. Each sub-screen stacks on the back stack; `BACK` returns one level. Use `+com.android.settings` to start from the top level.
- Switch rows: the `android.widget.Switch` and its parent row are both `checkable`; tap the row and verify in `ui_dump` that the switch's `checked` flag flipped.
- Lists are long: page with `swipe`, then `ui_find_element` again, rather than guessing positions.

## Chrome

- Package `com.android.chrome`. The address bar is an EditText, usually `com.android.chrome:id/url_bar`: tap it, paste the URL with `clipboard_set({ text, paste: true })`, then `key_event({ keycode: "ENTER" })`.
- Web content appears in the dump only as far as the page exposes accessibility information; scroll it with `swipe` on the page area below the toolbar.
- Links opened from other apps may show in a Custom Tab (a lighter toolbar); `BACK` dismisses it.
