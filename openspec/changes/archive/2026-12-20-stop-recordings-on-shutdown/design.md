# Design

## Context

See proposal.md for the motivation. `screen_record_start` runs `adb shell screenrecord` as a child process and keeps it in maps inside `src/tools/vision.ts`. `screen_record_stop` finds the process on the device by its output path, sends it SIGINT and waits for it to exit, which is when the file is complete. `src/utils/shutdown.ts` imports only from `src/utils/`, and a client such as Claude Code sends SIGKILL 0.5 s after SIGINT.

Audio already solves the same problem: its processes are tracked in `src/utils/audio.ts`, which refuses new ones and ends the running ones at shutdown.

## Goals / Non-Goals

**Goals:**
- Get the stop signal on its way before anything else in shutdown.
- Follow the pattern audio uses.

**Non-Goals:**
- Changing what `screen_record_start` and `screen_record_stop` do or say outside shutdown.

## Reproduction on the unmodified code

Built commit `16e16a6` on the feature branch before any source edit and tested with a small Node built-ins-only harness outside the repository. It started `node dist/index.js`, spoke MCP directly over stdio, used only Galaxy A04e `R83W50SCEDM` (Samsung SM-A042M, Android 14/API 34), and passed that serial to the tool and every adb call. Each recording had a 12 s time limit and a unique path. The harness polled `pgrep -f` for that exact path, pulled the file after the process exited, and checked it with `ffprobe`.

| Case | Shutdown sent | `screenrecord` gone | Kept running after shutdown | Pulled file plays (`ffprobe`) |
| --- | ---: | ---: | ---: | --- |
| Close server stdin | 2.054 s after start request | 12.845 s after start request | 10.791 s, at the time limit | Yes: H.264, 720×1600, 9.648 s |
| SIGINT to the server's own process group | 2.055 s after start request | 2.397 s after start request | 0.342 s | Yes: H.264, 720×1600, 1.353 s |

Times are from the first empty poll after the last matching process and are approximate to the polling interval. Both servers exited with code 0. No matching process remained, and only the two test files were removed. In the process-group case the local `adb` dies with the server, and the device then stops `screenrecord` by itself.

### A second signal breaks the file

On the same phone, `screenrecord` was stopped with SIGHUP or SIGINT, followed by a SIGINT after a pause, and the file was pulled once it had exited.

| Pause before the second signal | Files that play (`ffprobe`) |
| --- | ---: |
| No second signal | 4 of 4 |
| 20 ms | 0 of 4 |
| 60 ms | 0 of 4 |
| 120 ms | 1 of 4 |
| 200 ms | 3 of 4 |

## Results with the change

Same phone, 15 s time limit. "Gone" is how long `screenrecord` kept running after the shutdown was sent.

| Case | Build | Files that play (`ffprobe`) | `screenrecord` gone |
| --- | --- | ---: | ---: |
| SIGINT to the process group | unmodified | 8 of 8 | 253–512 ms |
| SIGINT to the process group | shutdown signal only, `adb` in the server's group | 8 of 8 | 249–297 ms |
| SIGINT to the process group | this change | 8 of 8 | 512–647 ms |
| Close server stdin | this change | 3 of 3 | 488–660 ms |
| SIGINT to the server, SIGKILL 0.5 s later | this change | 3 of 3 | 501–681 ms |

The second row played every time, but only by timing: the table above shows what a second signal does when it arrives sooner.

Closing stdin 0 to 500 ms after sending `screen_record_start`, 18 times, left no `screenrecord` running. With a fake `adb` that never answers, the server exited after 5.05 s, at its time limit.

With the server told that it runs on Windows (`process.platform` overridden on Linux, so that `adb` shares its process group and the 250 ms wait applies), SIGINT to the process group gave 8 of 8 files that play, and the other two cases 3 of 3 each.

## Decisions

### Move the recording state to `src/utils/screen-record.ts`
The maps, the process pattern and the function that stops `screenrecord` on the device move there. The tools stay in `vision.ts` and import them.

- *Have `shutdown.ts` import from `vision.ts`*: makes a utility depend on a tool module.
- *Let tool modules register clean-up functions*: one more mechanism for a single user.

### Signal first, then wait alongside the rest
`stopEverything()` starts the recordings' stop before it touches the streams and sessions, and waits for it together with them. The signal is one adb command, which the device can finish even if the server is killed right after. Waiting lets the file be completed when the client allows the time.

### Repeat the signal only when no process was found
Right after `screen_record_start`, the local `adb` runs but `screenrecord` may not exist on the device yet, so the first lookup finds nothing. The command reports whether it found a process. If not, and the local `adb` is still running, it is sent again after a short pause. Once a process has been signalled it is not signalled again, because a second SIGINT may end it before it finishes the file.

The stop is complete when the local `adb` process has closed, which follows from `screenrecord` exiting. Shutdown does not kill that process: its close would then no longer show that the file is complete.

### Refuse at the point of starting
The check runs immediately before the process is started, with nothing awaited between them. A start that was still resolving its device when shutdown began is therefore refused, and one that got through is already in the map.

### Give the recording's `adb` its own process group
Ctrl+C sends SIGINT to the terminal's whole foreground process group, which includes the child. When the local `adb` dies, the device stops `screenrecord` by itself, and the SIGINT from the shutdown then arrives as a second signal while the file is being finished. `detached: true` puts the child in its own group, so the shutdown's signal is the only one.

Not on Windows, where `detached` opens a console window. There the shutdown waits up to 250 ms for the local `adb` to close, and signals the device only if it is still running. Ctrl+C ends that `adb` too, so the device gets one stop signal; when the client closes the connection the `adb` keeps running, and the signal goes out 250 ms later than elsewhere. The reason for the shutdown is not used: Ctrl+C can also end the client first, and the server then sees a closed connection.

- *Do the same as on Windows everywhere*: delays the signal, when a client may kill the server after 0.5 s.

## Risks / Trade-offs

- [Over Wi-Fi the signal can take longer than the 0.5 s a client allows] → The command has been handed to `adb`, a separate process, by then. It is the best that can be done without a warning.
- [A child outlives a server that crashes without running shutdown] → The recording ends at its time limit, as before; an abrupt kill without warning is out of scope.
- [The Windows path was only run with the platform overridden on Linux, not on Windows] → If Ctrl+C does not end the local `adb` there, the signal is still sent after the wait. A file that does not play would mean that `adb` took longer than 250 ms to end.
