# Design

## Context

See proposal.md for the motivation. The relevant state:

- `input_text` sends one `INJECT_TEXT` message. `serializeInjectText()` throws above 300 bytes, the handler catches it and runs `adb shell input text`.
- The scrcpy server turns `INJECT_TEXT` into one key press and release per character and does not wait for the app to handle them. It reports a character it has no key for only in its own log.
- `setClipboardViaScrcpy(serial, text, paste)` already exists for `clipboard_set`. With `paste`, the server sets the clipboard and then presses the PASTE key, on Android 7 and later. On older versions it only sets the clipboard, and nothing tells the client.

Measured on a Galaxy A04e (SM-A042M, Android 14) with scrcpy server 3.3.4, into a `<textarea>` in Chrome that reported its content back. One try each:

| How it was sent | Bytes | Result | Time |
|---|---|---|---|
| Split, all messages in one write | 701 | complete | 11 s |
| Split, all messages in one write | 1,062 | complete | 19 s |
| Split, all messages in one write | 1,537 | 1,071 of 1,342 characters, out of order after 996 | 21 s |
| Split, all messages in one write | 3,084 | 1,360 of 2,694 characters, out of order after 1,006 | 27 s |
| Split, 5 s between messages | 1,537 | complete | 27 s |
| Paste, with line breaks | 750 | complete | 0.2 s |
| Paste, with `¿¡` and an emoji | 3,092 | complete | 0.2 s |

Why typing breaks after about 1,000 characters in Chrome was not found. The system log of the failed run of 1,537 bytes has only "Asynchronous input event injection failed", with no "stale" lines, and 1,062 bytes arrived complete after 19 s. So the age of the events, which is the cause in the native field below, does not explain it.

Measured later on the same phone, one `INJECT_TEXT` message into a multi-line `EditText` of a small test app:

| Bytes | Tries | Result |
|---|---|---|
| 290 | 6 | the last 4 to 13 characters missing in 5 tries, complete in 1 |
| 150 | 2 | complete |
| 100 | 6 | complete, in 5 to 6 s each, with no "stale" lines in the log |

Here the cause is known: the system log says "Dropped event because it is stale". Android drops a key press that has waited too long. This field took about 25 characters per second, and what was typed in about the first 10 s arrived. The speed depends on the device and the app, so no typed length is safe everywhere.

## Goals / Non-Goals

**Goals:**
- A long text arrives complete without a limit that depends on the speed of the device.

**Non-Goals:**
- Pasting without a session. ADB has no clipboard command on stock Android 10 and later.

## Decisions

### Paste above 100 bytes
The handler compares the UTF-8 length with a new constant, `TEXT_PASTE_THRESHOLD`, of 100 bytes. Above it, it calls `setClipboardViaScrcpy()` with `paste`; otherwise it types as before. 100 bytes took 5 to 6 s in the native field above, against the 10 s or so after which key presses were dropped. `TEXT_MAX_LENGTH` stays at 300, because it is the limit of scrcpy for one message and not a choice of this tool.

Alternatives:
- *Paste only above 300 bytes*, the limit of one message (the first version of this change): leaves the clipboard alone for more text, but text just under the limit loses its end in a slow field and the tool reports a success.
- *Split and send at once* (suggested in the issue): loses text above about 1,000 characters and reports a success.
- *Split with a pause*: complete at 5 s per message, but the call takes that long on fast devices too, and a slower app can still lose text.
- *Split up to a safe length and refuse the rest*: leaves the clipboard alone, but the safe length is a guess and the agent needs a second call.
- *Always paste*: would replace the clipboard for every word typed, and some apps react to key presses but not to a paste.

### Refuse what does not fit in one clipboard message
The scrcpy client sends at most 262,130 bytes of clipboard text (256 KiB less the header), in 1.25, 3.3.4 and 4.1 alike, and that is the limit here. A larger text could fail on the device after the tool has reported a success: Android limits what one call to its clipboard service can carry to about 1 MB, and holds text at two bytes per character. The tool refuses it before anything is sent, with or without a version that can paste. It does not go on to ADB, which types about 60 characters per second and is stopped after 30 s, so it would enter only the start.

### Do not restore the clipboard
The app reads the clipboard when it handles the PASTE key, at a moment the server cannot see. Putting the old content back too early would paste the old content. scrcpy also reads only text, so an image would be lost anyway. The message says that the clipboard was replaced.

### Check the Android version before a paste
The handler reads `ro.build.version.sdk` before a paste. Below 24 it does not paste, because the server would only set the clipboard and the tool would report a success with nothing entered. It types up to `TEXT_MAX_LENGTH` and sends longer text through ADB, which is what happens today: ADB cannot type accented letters, so using it from 100 bytes would break text that works. The read is one short shell command, and only text above 100 bytes pays for it. The read gives up after 2 s instead of the 30 s default of a shell command. A version that is not a number or cannot be read counts as new enough: nearly every device is, and going through ADB would fail on accented letters while the session still works.

## Risks / Trade-offs

- [The user or the agent loses what was on the clipboard] → Only for text of more than 100 bytes, and the message and the description say so.
- [Apps that block pasting get nothing, and the tool reports a success] → The description and the skill say to read the field back. Calls of up to 100 bytes type the text, but each piece has to arrive before the next is sent: calls return before the app has handled the keys, so quick calls pile up and lose text as one long message does.
- [The long text stays on the clipboard, where other apps may read it] → Same as `clipboard_set`. Passwords are normally shorter than 100 bytes and are still typed.
- [A second change of the clipboard right after a paste could reach the app first] → A paste took 0.2 s at most, and calls made one after another are further apart. The skill says not to send clipboard and long text calls in parallel.
- [On Android older than 7, text of 101 to 300 bytes is typed and can lose its end in a slow field] → As today. Nothing better is available there: ADB cannot type accented letters.
- [A field much slower than the one measured could lose part of 100 bytes] → The device check repeats 100 bytes in the native field, and the skill says to read the field back.
- [On Android older than 7, a version that cannot be read leads to a paste that enters nothing, and the tool reports a success] → Nothing tells such a device from a newer one when the read fails. A failed read while the session works should be rare, and so are these versions. Typing instead could lose the end of the text on every newer device. The description says to read the field back.
- [Measured on one phone] → The device check covers a web page and a native text field.
