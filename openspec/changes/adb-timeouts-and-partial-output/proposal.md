# Proposal

## Why

Every adb command that sets no limit of its own is stopped after 30 s, and a command that fails loses what it had printed. Three items of issue #113 come from this:

- `file_push`, `file_pull`, `app_install` and the pull of `screen_record_stop` fail on large files. Trying again hits the same limit.
- `shell_exec` drops the output of a command that runs over 30 s, and neither the error nor the tool description mentions the limit.
- `file_list` does not say which entries it could not read. When `ls` fails for one of them, as for `/proc/1`, it returns an error for the whole directory. When `ls` only shows them without details, as for `/` on a device that is not rooted, it leaves them out silently.

They were found by reading the code. How `ls` reports entries it cannot read was then measured on a Galaxy A04e (Android 14); `design.md` has the results.

## What Changes

- Pushes, pulls and installs may take up to 10 minutes.
- `shell_exec` gets an optional `timeout` in seconds (default 30, at most 600). A command that reaches it returns the output so far, marked as timed out, instead of an error.
- `file_list` returns the entries it could read, with a warning about the rest. A directory that cannot be listed at all is still an error.
- The error of any adb command stopped by its limit says that it timed out, and after how long.

Out of scope:

- The other two items of #113: long text in `input_text`, and Wi-Fi serials in file names on Windows.
- Progress reports during a transfer.
- Stopping, on the device, a shell command that timed out. The result says that it may still be running.

## Capabilities

### New Capabilities

- `shell-commands`: running a shell command on the device: its time limit, and what is returned when it is reached.
- `device-files`: copying files to and from the device, and listing its directories.
- `app-install`: installing an APK from the host.

### Modified Capabilities

- `screen-recording`: adds that a long recording can be pulled to the host. The existing requirements do not change.

## Impact

- Code: `src/utils/adb.ts`, `src/utils/constants.ts`, `src/tools/shell.ts`, `src/tools/files.ts`, `src/tools/apps.ts`, `src/tools/vision.ts`.
- API, additions only: the `timeout` input and `timedOut` output of `shell_exec`, and the optional `warning` output of `file_list`. Two cases that answered an error now answer a result: a `shell_exec` that timed out and a `file_list` where `ls` failed for some entries only.
- Tests: `tests/adb.test.ts`, `tests/shell.test.ts`, `tests/files.test.ts`, and tests for the limit of each transfer.
- Docs: `README.md`, `docs/PLAN.md`.
- Dependencies: none.
