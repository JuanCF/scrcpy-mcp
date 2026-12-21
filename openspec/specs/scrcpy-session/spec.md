# scrcpy-session Specification

## Purpose

Gives each device at most one scrcpy session that tools can rely on, and makes starting, restarting and stopping it safe for other devices and for work already under way.

## Requirements

### Requirement: Options left out keep what is running
While a session is active, `start_session` SHALL change only the options the caller gives. It SHALL reuse the session when none of them differs from what is running, and SHALL otherwise restart it with the other options unchanged.

#### Scenario: No options
- **WHEN** a session is active with a `maxSize` of 720 and `start_session` is called without options
- **THEN** the same session is reused and its `maxSize` is still 720

#### Scenario: Option that is already set
- **WHEN** a session is active with `stayAwake` on and `start_session` is called with `stayAwake: true`
- **THEN** the same session is reused

#### Scenario: One option differs
- **WHEN** a session is active with a `maxSize` of 720 and `stayAwake` off, and `start_session` is called with `stayAwake: true`
- **THEN** the session is restarted with `stayAwake` on and a `maxSize` of 720

### Requirement: Defaults apply to a new session
When no session is active for the device, `start_session` SHALL use the documented default for every option the caller leaves out.

#### Scenario: First session
- **WHEN** no session is active and `start_session` is called without options
- **THEN** a session starts with a `maxSize` of 1024, 30 frames per second and no audio

#### Scenario: Connection dropped
- **WHEN** the connection of a session with audio has dropped and `start_session` is called without options
- **THEN** a new session starts without audio

### Requirement: A restart does not cut audio off
`start_session` SHALL return an error, and SHALL leave the session running, when it would have to restart a session whose audio is being recorded, streamed or captured, or is about to be. The error SHALL name the use and how to end it.

#### Scenario: Plain start during a recording
- **WHEN** an audio recording is in progress and `start_session` is called without options
- **THEN** the session is reused and the recording goes on

#### Scenario: Different option during a recording
- **WHEN** an audio recording is in progress on a session with `stayAwake` off and `start_session` is called with `stayAwake: true`
- **THEN** the result is an error that names the recording and `audio_record_stop`, and the recording goes on

#### Scenario: Audio turned off during a live stream
- **WHEN** audio is being streamed to the host and `start_session` is called with `audio: false`
- **THEN** the result is an error that names the stream and `stop_audio_stream`, and the stream goes on

#### Scenario: Audio tool that is still starting
- **WHEN** `audio_record_start` has been called and has not returned yet, and `start_session` is called with an option that needs a restart
- **THEN** the result is an error and the recording starts

#### Scenario: Control connection dropped during a recording
- **WHEN** an audio recording is in progress, the session's control connection drops while its audio keeps flowing, and `start_session` is called
- **THEN** the result is an error that names the recording, and the recording goes on

#### Scenario: Audio not in use
- **WHEN** a session has audio, nothing uses it, and `start_session` is called with `audio: false`
- **THEN** the session is restarted without audio

### Requirement: Stopping a session is always possible
`stop_session` SHALL end the session even when its audio is in use.

#### Scenario: Stop during a recording
- **WHEN** an audio recording is in progress and `stop_session` is called
- **THEN** the session ends and the recording is finished with what it captured so far

### Requirement: Sessions of different devices do not affect each other
Starting, using or stopping a session on one device SHALL NOT affect a session on another device, including sessions of another scrcpy-mcp process on the same computer.

#### Scenario: Two devices started together
- **WHEN** `start_session` is called for two devices at the same time
- **THEN** both sessions start, and a tap sent to one device arrives on that device only

#### Scenario: One of two sessions stopped
- **WHEN** sessions are active on two devices and one is stopped while the other is starting or in use
- **THEN** the other device's session starts or keeps working

#### Scenario: Slow device
- **WHEN** a session start is under way on one device and `start_session` is called for another
- **THEN** the second start does not wait for the first

### Requirement: A device has at most one session
Starts and stops for one device SHALL take effect one after the other, in the order they were requested, so that no session is left that `stop_session` cannot end.

#### Scenario: Overlapping starts
- **WHEN** `start_session` is called twice at the same time for one device, without options
- **THEN** both calls succeed, and one scrcpy server runs on the device

#### Scenario: Stop during a start
- **WHEN** `stop_session` is called while a start is under way for the device
- **THEN** no session is active for the device once `stop_session` has returned

#### Scenario: Start after a failed start
- **WHEN** a start fails while another is waiting for the same device
- **THEN** the waiting start is still attempted

### Requirement: A replaced session leaves nothing behind
When a new session replaces one whose connection dropped, the server SHALL release what the old one still holds on the host and on the device.

#### Scenario: Cable unplugged and plugged in again
- **WHEN** the connection of a session dropped because the cable was unplugged, the cable is plugged in again and `start_session` is called
- **THEN** a new session starts, and neither a port forwarding nor a decoder process of the old one is left

### Requirement: No session starts during shutdown
A session start that is waiting for its turn when the server begins to shut down SHALL fail without starting a server on the device.

#### Scenario: Shutdown with a waiting start
- **WHEN** two starts for one device overlap and the server begins to shut down before the second one's turn
- **THEN** the second start fails, and no session is left on the device
