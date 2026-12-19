# Design

## Context

See proposal.md for the motivation. Without a session, or when sending through scrcpy throws, the `clipboard_set` handler calls `setClipboardViaAdb()` in `src/tools/clipboard.ts`. It runs one of two commands and returns `true` unless adb exits with a non-zero status:

- Android 10 and later: `echo "<base64>" | base64 -d | cmd clipboard set`
- Older versions: `echo "<base64>" | base64 -d | xargs -0 am broadcast -a clipper.set -e text`

`execAdbShell()` returns stdout only, so anything the command prints to stderr is lost.

Results of calling the current server through a stand-in `adb` that runs these pipelines with fake `cmd` and `am` commands:

| Device answer | Clipboard set | Result today |
|---|---|---|
| `cmd` prints `No shell command implementation.` to stderr, exits 0 | no | success |
| `cmd` cannot find the service, exits 20 | no | error |
| `cmd` prints nothing, exits 0 | yes | success |
| `Broadcast completed: result=0` (no receiver) | no | success |
| `Broadcast completed: result=-1, data="Text is copied into clipboard."` (Clipper) | yes | success |

Where those answers come from:

- `ClipboardService` does not implement a shell command in AOSP's Android 10 to 16 release branches or in `main`. `Binder` then prints `No shell command implementation.` to stderr and returns 0. `cmd clipboard get` did exactly this on a Galaxy S23 Ultra with Android 16 (#63).
- `am broadcast` prints the result code that the receiver left. It starts at 0, and Clipper sets it to -1 (`RESULT_OK`) once it has set the text.

On a Galaxy A04e (SM-A042M, Android 14), `cmd clipboard set` printed nothing to stdout and `No shell command implementation.` to stderr, and exited with 0. The clipboard kept its previous text.

## Goals / Non-Goals

**Goals:**
- Decide from the device's answer, with no extra adb calls.
- Keep the ADB path for devices where it works.

**Non-Goals:**
- Changing `setClipboardViaScrcpy()` or waiting for scrcpy's acknowledgement. In scrcpy 3.3.4 and 4.1 the server sends it whether or not Android accepted the text.

## Decisions

### Any error output from `cmd clipboard set` is a failure
The command is run with `execAdb()`, which also returns stderr. It worked only if it exits with 0 and stderr is empty. `clipboard_get` already applies this rule to `cmd clipboard get`.

- *Matching `No shell command implementation.` only*: misses other failures that exit with 0, such as a missing `base64`, whose error does not change the exit status of the pipeline.
- *Reading the clipboard back*: since Android 10 the shell may not read it, so the check would fail on the same devices.
- *Removing this command, since stock Android lacks it*: a vendor build may have it, and trying it costs one call.

### The broadcast must report `result=-1`
The output must have a line that starts with `Broadcast completed: result=-1`, with the whole code matched so that `result=-10` does not pass. Nothing else counts as a success, including output with no such line. Checking stdout also covers Android 6 and older, where adb does not return the exit status or keep stderr separate.

- *Checking that Clipper is installed*: it receives the broadcast only while it is running, so being installed is not enough.

### The ADB helper returns the reason
`setClipboardViaAdb()` returns whether the text was set and, if not, why: the command's error output, the adb error, or that no app handled the broadcast. The handler puts the reason in the existing error format, followed by the advice to call `start_session` and try again. The reason also goes to the server log.

The adb error text repeats the full command, which holds the clipboard text in base64. Only the device's error output is used from it, so that the text does not end up in the log or fill the error message. When there is none, for example after a timeout, the reason is a fixed text, because Node's own message repeats the command too.

## Risks / Trade-offs

- [Calls that returned a success now return an error on most phones] → Those calls did nothing. The error says what to do instead.
- [A device may print a harmless warning to stderr although the text was set] → The result is a false error, and following its advice still sets the text. A false success gives the agent no hint.
- [An app other than Clipper may set the text and leave the result at 0] → `clipper.set` is Clipper's own action, and its receiver sets -1.
- [No device older than Android 10 to test on] → That path is covered by unit tests with the outputs above, taken from the Android and Clipper sources.
