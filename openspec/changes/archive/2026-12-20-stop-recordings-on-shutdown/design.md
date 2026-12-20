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

The rows above were measured before the check on the device was added. With it, on the same phone:

| Case | Files that play, without the check | With the check |
| --- | ---: | ---: |
| SIGHUP on the device, then close server stdin | 1 of 5 | 8 of 8 |
| SIGINT to the process group, or to the server with SIGKILL 0.5 s later, or close stdin | not repeated | 9 of 9 |

SIGINT to the process group 20 to 220 ms after a `screen_record_stop` was sent gave 21 of 21 files that play, all within 0.9 s. Before the shutdown handled that case, the recording went on to its time limit in 4 of 8 runs (with pauses of 0 to 150 ms).

## Decisions

### Move the recording state to `src/utils/screen-record.ts`
The maps, the process pattern and the function that stops `screenrecord` on the device move there. The tools stay in `vision.ts` and import them.

- *Have `shutdown.ts` import from `vision.ts`*: makes a utility depend on a tool module.
- *Let tool modules register clean-up functions*: one more mechanism for a single user.

### Signal first, then wait alongside the rest
`stopEverything()` starts the recordings' stop before it touches the streams and sessions, and waits for it together with them. The signal is one adb command, which the device can finish even if the server is killed right after. Waiting lets the file be completed when the client allows the time.

### Repeat the command until one signal was sent, and never send a second
Right after `screen_record_start`, the local `adb` runs but `screenrecord` may not exist on the device yet, so the first lookup finds nothing. An adb command can also fail. In both cases, and while the local `adb` is still running, the command is sent again after a short pause.

A second signal would end `screenrecord` before it finishes the file, and the server cannot always know whether one was delivered. So the command checks on the device: `screenrecord` catches SIGINT only until its first stop signal, which shows in `SigCgt` in `/proc/<pid>/status`. One that does not catch it is not signalled.

The stop is complete when the local `adb` process has closed, which follows from `screenrecord` exiting. Shutdown does not kill that process: its close would then no longer show that the file is complete.

### Include a `screen_record_stop` in progress
That stop has already taken the recording out of the map, so the shutdown waits for it as well. Ctrl+C also ends its adb command, perhaps after the signal was sent. The stop then uses the shutdown's command, with its check on the device, instead of ending the recording's `adb`, which would add a second signal.

### Refuse at the point of starting
The check runs immediately before the process is started, with nothing awaited between them. A start that was still resolving its device when shutdown began is therefore refused, and one that got through is already in the map.

### Keep the recording's `adb` out of reach of Ctrl+C
Ctrl+C sends SIGINT to the terminal's whole foreground process group, which includes the child. When the local `adb` dies, the device stops `screenrecord` with SIGHUP, and the SIGINT from the shutdown then arrives as a second signal while the file is being finished. `screenrecord` restores the default signal handlers at the first signal, so the second one ends it. `detached: true` puts the child in its own group, so the shutdown's signal is the only one.

On Windows `detached` can open a console window, so `windowsHide: true` is used there. With piped stdio, libuv then passes `CREATE_NO_WINDOW`, and the child does not share the server's console, which is where Ctrl+C is delivered. Node's issue #29837 reports this effect: a child started with `windowsHide: true` does not get the Ctrl+C.

- *On Windows, wait a moment and signal only if the local `adb` still runs*: delays every shutdown, and leaves a race if `adb` ends just after the wait.
- *Rely on the check on the device alone*: if the local `adb` dies just after the shutdown's signal, the SIGHUP that follows is the second one.

## Risks / Trade-offs

- [Over Wi-Fi the signal can take longer than the 0.5 s a client allows] → The command has been handed to `adb`, a separate process, by then. It is the best that can be done without a warning.
- [A child outlives a server that crashes without running shutdown] → The recording ends at its time limit, as before; an abrupt kill without warning is out of scope.
- [Not run on Windows] → The isolation there rests on libuv's source, the Windows documentation and Node's issue #29837. If Ctrl+C did reach the local `adb`, the check on the device still keeps the shutdown from sending a second signal; closing the connection, which is how a client normally ends the server, is not affected.
