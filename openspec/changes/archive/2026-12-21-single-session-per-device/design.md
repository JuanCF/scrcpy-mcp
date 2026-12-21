# Design

## Context

See proposal.md for the motivation. `src/utils/scrcpy.ts` keeps one session per serial in a map. `startSession()` reuses the stored session when its options match, and otherwise stops it and starts another. Pending starts are tracked for shutdown only.

What shapes the approach:

- `adb forward` silently replaces a forwarding for the same port, also one of another device, and `--remove` finds it by port alone (`adb_listeners.cpp`). Closing one session can therefore remove another's forwarding.
- Several things are keyed by serial and not by session, such as the audio hub. Closing an old session while a new one is up ends the new one's audio.
- The viewer is ffplay reading the MJPEG server, which is keyed by serial and takes its frames from whatever session the serial has. Only the process handle is kept on the session.
- `sessionOptionsMatch()` already treats an option that is `undefined` as "don't care". The tool's schema fills in defaults, so it never gets one.
- Audio tools claim their use of a device before they start (`audioClaims` in `src/tools/audio.ts`) and already refuse a restart that would cut off another audio user.
- A client may kill the server 0.5 s after asking it to stop.

## Goals / Non-Goals

**Goals:**
- One place that decides whether to reuse, restart or refuse, running with nothing else in progress for that device.
- The same rule about audio for `start_session` and the audio tools.

**Non-Goals:**
- Splitting `scrcpy.ts`.
- A general lock for all tools. Input and screenshots do not wait for the queue.

## Decisions

### A port per session, chosen by adb
`setupPortForwarding()` runs `adb forward tcp:0`, reads the port adb prints and returns it. The port is stored on the session, and closing the session removes that port. `closeSession()` clears the stored port before it removes the forwarding, so that closing twice cannot remove a port adb has given to someone else since. `SCRCPY_SERVER_PORT` goes away. Output without a port is an error.

- *A fixed range with `--no-rebind`*: needs a retry loop, and other programs use ports too.
- *Finding a free port in Node first*: another process can take it before adb does.

### A queue per device for starts and stops
A map holds the last pending operation of each serial, and each new one runs after it, whether it succeeded or failed. `startSession()` resolves the serial first and then queues. `stopSession()` queues as well. The entry is removed when the last operation settles.

The code that restarts a session calls `closeSession()` directly. Calling `stopSession()` from inside the queue would wait for itself.

Each start checks whether shutdown has begun when its turn comes, not only when it is called. `stopAllSessions()` does not queue: it closes what is stored at once, as today, because there is no time to wait.

`stopSession()` returns whether there was a session, so that `connect_wifi` learns about one that was still starting when it was called.

- *Returning the pending start's promise to the second caller*: ignores that the two may ask for different options, and does not cover stops.

### Options are merged inside the queue
The defaults leave the `start_session` schema and stay in the descriptions. For an active session, the wanted options are the running ones with the caller's on top, and they are compared after filling in the defaults. `audioSource` and `audioDup` count only when the wanted options have audio on. When they match, the session is reused.

A session whose connection dropped does not pass its options on, with one exception: the audio tools carry them over today, so that a long automation keeps its screen-awake settings, and they continue to. An audio tool sends only its audio options and says which use it is; `startSession()` takes the others from the stored session when its turn comes, so a restart queued ahead of it is not undone by an earlier copy.

An option such as `screenOffTimeout`, which has no "off" value, can only be dropped with `stop_session`.

### The refusal is decided in the queue, from one list of audio users
The claims move from `src/tools/audio.ts` to `src/utils/audio.ts`, next to the hub, with a function that lists the users of a device: attached sinks plus claims. `startSession()` asks for that list before it closes an active session, and throws when it is not empty. The message names each use and how to end it: `audio_record_stop`, `stop_audio_stream`, or waiting for the clip to finish.

An audio tool that needs a restart holds a claim of its own, so it tells `startSession()` which use it is and that one is left out of the list.

- *Checking in the `start_session` handler*: an audio tool could claim between the check and the restart.
- *Restarting and saying so in the reply*: rejected. The recording would be cut short before the caller reads it.

### Audio tools go through `startSession()` only
`ensureAudioSession()` no longer stops the session and the MJPEG server itself. It asks `startSession()` for audio with its source and reports a restart when the session it gets back is not the one from before. Its message about conflicting audio settings is kept.

Today these tools restart a session that has audio on but did not get it from the device, which gives the capture another try. Saying which use it is also asks for that, so `startSession()` does not reuse such a session for an audio tool. `start_session` does reuse it.

### The viewer belongs to the MJPEG server's entry
`viewerProcess` moves from the session to the entry in `mjpeg.ts`. Stopping the stream kills it without needing a session, starting the stream again replaces it, and `closeSession()` no longer touches it. While a session restarts the server has no frames to send, and the window keeps its last one until the new session delivers.

- *Closing dropped sessions and leaving the viewer where it is*: closes a window that would have recovered.
- *Handing the process over to the new session*: more state to move, for something the session never uses.

### A dropped session is closed before it is replaced
With the stored session no longer active, `startSession()` calls `closeSession()` on it before it starts another. The session counts as active only while its control socket is open, and a dropped control socket does not end the audio socket, so the same list of audio users is checked first: a recording, stream or clip still running refuses the replacement, as for an active session. When the whole connection is gone, the audio hub has already stopped and nothing is refused.

## Risks / Trade-offs

- [`stop_session` during a start now waits for it, which can take many seconds when the start runs into its timeouts] → It used to report a success that was not true.
- [Closing a dropped session runs adb commands against a device that may not answer] → They have timeouts and their errors are ignored. The start that follows needs the device anyway.
- [A caller that relied on a plain `start_session` to go back to the defaults gets the running options] → The README says how it works, and `stop_session` followed by `start_session` gives the defaults.
- [If a restart fails, the stream is left running without a session and the window shows its last frame] → The caller gets the error. `stop_video_stream` closes the window, and the next session revives it.
- [A session restarted with another `maxSize`, or after a rotation in between, is scaled into the existing window] → ffplay keeps the aspect ratio. The next rotation reopens the window at the right size, as today.
- [The MJPEG port is still fixed by default, so two streams need different `port` values] → Not changed here. The error already names the port.
