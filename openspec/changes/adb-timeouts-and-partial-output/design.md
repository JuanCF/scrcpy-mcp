# Design

## Context

See proposal.md for the motivation. The relevant state of the code:

- `execAdb()` takes a limit and uses `DEFAULT_TIMEOUT` (30 s) without one. The four transfers and `shell_exec` pass none.
- When it fails it throws a plain `Error` whose message holds stderr or Node's message. The output is only reachable through `cause`, untyped.
- `shell_exec` reads the exit status from a record printed after the command. A command that is cut off never prints it, and `splitExitStatus()` already answers `null` for that.
- `file_list` goes through `execAdbShell()`, which returns stdout only.

## Measurements

`execFile` through `promisify`, Node 24.22.1 on Linux, on the host with `sh` in place of adb:

| Case | `code` | `killed` | stdout and stderr on the error |
| --- | --- | --- | --- |
| Stopped by `timeout` | `null` | `true` | what was printed before |
| Exit status 1 | `1` | `false` | all |
| Over `maxBuffer` | `ERR_CHILD_PROCESS_STDIO_MAXBUFFER` | not set | what fitted |
| Killed by a signal from elsewhere | `null` | `false` | what was printed before |

So a time-out can be recognised, and the output is there.

A command that timed out, on a Galaxy A04e (Android 14), limit 2 s:

| Command | On the device after the limit |
| --- | --- |
| `echo a; sleep 31; echo b` | gone about 1 s later; `echo b` never ran |
| The same, ignoring SIGHUP | went on to its end |

So adb closing usually stops the command, but not always, and the notice that it may still be running is right.

`ls -laH` on the same phone (toybox 0.8.9) has two forms for entries it cannot read:

| Path | Exit status | Form |
| --- | --- | --- |
| `/` | 0 | rows such as `d?????????   ? ?      ?             ?                ? data_mirror`, nothing on stderr; links end in ` -> ?` |
| `/proc/1` | 1 | `ls: /proc/1/cwd: Permission denied` on stderr, and no row for the entry |

## Goals / Non-Goals

**Goals:**
- One place that knows how an adb command failed.
- No change for the callers of `execAdb()` that only read the message.

**Non-Goals:**
- `execAdbRaw()`, used for screenshots only.
- The pushes of the scrcpy server and the launcher, which are small and set their own 30 s.
- Devices whose adb does not separate stderr or report exit statuses (before Android 7). Listings there behave as today.

## Decisions

### A typed error from `execAdb()`
`execAdb()` throws an `AdbError`, a subclass of `Error`, with `stdout`, `stderr`, `timedOut` and `exitCode`. `cause` stays. `timedOut` is `killed === true` with a `null` code, as measured. `exitCode` is the code when it is a number, else `null`: adb did not start, or was stopped before it could exit. On a time-out the message says `timed out after N s`, followed by stderr if there is any.

- *Read `cause` in each tool*: `shell_exec` already does it for stderr. It would repeat the same casts and the time-out test in every tool.
- *Return a result instead of throwing*: every caller would have to check it.

### One limit for transfers
A constant `TRANSFER_TIMEOUT` of 600000 ms for the four calls. `DEFAULT_TIMEOUT` stays at 30 s, so a device that hangs is still noticed quickly by everything else.

- *A limit worked out from the file size*: needs a guess of the speed, which over Wi-Fi varies a lot.
- *No limit*: a hung adb would hold the call for ever.
- *A parameter*: the caller seldom knows how long a copy takes.

### `timeout` of `shell_exec` in seconds, at most 600
Seconds match `duration` and `maxDuration` of the recording tools. The maximum equals the transfer limit.

### A time-out of `shell_exec` is a result, not an error
The tool already returns a non-zero exit as a result, because the output matters. The same holds here, and running `logcat` for a few seconds becomes a normal use. The text starts with `[timed out after N s; the command may still be running on the device]`, and `timedOut` is true and `exitCode` null in the structured result. The notice is added after `limitOutput()`, so it is never cut.

- *Answer with `isError`*: clients may show only the message or skip the structured result.
- *Run it under the device's `timeout`*: would also stop the command there, but it depends on the Android version and changes how every command is run. It can be added later without changing the interface.

### When a listing is partial
`file_list` calls `execAdb()` so that it can read the error. Rows with `?` in every field are looked for whether `ls` succeeds or fails, since one listing can have both forms. They give names for the warning and never entries, so the format of the output does not change.

A failure becomes a partial result only if all of these hold: adb exited by itself (`exitCode` is not `null`, so no time-out, signal or output over `maxBuffer` cut the listing off), at least one entry or refused name was parsed, stderr is not empty, and every line of stderr starts with `ls: `. The last one tells a refused entry from a lost connection, where the message is adb's own.

`warning` is one string: the number of refused names and messages together, and the first 10, names first. A directory with many refused entries could otherwise fill the answer.

- *Return the refused entries with the others*: owner, size and date would have to become optional or hold made-up values.
- *Ignore the exit status with `; true`*: a missing directory would look like an empty one.

## Risks / Trade-offs

- [An MCP client can give up on a call before 10 minutes] → The server cannot prevent it. The `timeout` description says that the client's own limit also applies. The copy goes on in the server.
- [A command that timed out may go on in the device] → The notice says so. On the phone measured, only one that ignores SIGHUP did.
- [A copy or installation that times out can leave part of a file, or finish later on the device] → As today, only much less often.
- [Both forms were measured on one phone only, and another version of `ls` may use a third] → A message on stderr of another form makes the result an error, as today. A row of another form is skipped without a warning, as today.
- [A client that treated a time-out as an error now gets a result] → `timedOut` and the first line of the text both say it.
