# screen-recording Specification

## Purpose

Lets an agent record the device screen to a file, without leaving a recording running on the device once the server that started it is gone.

## Requirements

### Requirement: Recordings stop when the server shuts down
When the client goes away or the server is asked to end, the server SHALL stop every screen recording it has started, on every device, instead of leaving it to run until its time limit.

#### Scenario: Client quits during a recording
- **WHEN** a recording is in progress and the client closes the connection
- **THEN** the device stops recording before the recording's time limit

#### Scenario: Recording that is still starting
- **WHEN** the client closes the connection right after calling `screen_record_start`, before the device has begun to record
- **THEN** no recording is left running on the device

#### Scenario: Recordings on two devices
- **WHEN** recordings are in progress on two devices and the client closes the connection
- **THEN** both devices stop recording

### Requirement: A recording stopped by shutdown can be played
The server SHALL let a recording it stops at shutdown finish its file, which SHALL stay on the device at the path given to `screen_record_start`.

#### Scenario: Client quits
- **WHEN** a recording is in progress and the client closes the connection
- **THEN** the file on the device can be played

#### Scenario: Ctrl+C in a terminal
- **WHEN** the server runs in a terminal, a recording is in progress and the user presses Ctrl+C
- **THEN** the device stops recording and the file on the device can be played

### Requirement: No recording starts during shutdown
`screen_record_start` SHALL return an error, and SHALL NOT start a recording, once the server has begun to shut down.

#### Scenario: Start that arrives during shutdown
- **WHEN** the server is shutting down and `screen_record_start` is called
- **THEN** the result is an error and the device does not record

### Requirement: An unreachable device does not block shutdown
The server SHALL still exit within its shutdown time limit when a device with a recording does not answer.

#### Scenario: Device out of reach
- **WHEN** a recording was started on a device that can no longer be reached and the client closes the connection
- **THEN** the server exits within its shutdown time limit

### Requirement: A large recording can be pulled to the host
`screen_record_stop` SHALL let the copy of the recording to the host run for up to 10 minutes. A copy that reaches the limit SHALL be reported as timed out, and the recording SHALL stay on the device.

#### Scenario: Copy longer than 30 seconds
- **WHEN** a recording that takes 2 minutes to copy is stopped with `pullToHost`
- **THEN** the file is saved on the host and the result is a success

#### Scenario: Copy that reaches the limit
- **WHEN** the copy has not finished after 10 minutes
- **THEN** the result is an error that says it timed out, and the file is still on the device

### Requirement: The default name of a pulled recording is valid on every system
When `screen_record_stop` pulls a recording and no `localPath` is given, the file name SHALL be `recording-<serial>.mp4`, with every character of the serial other than ASCII letters, digits, dots, dashes and underscores replaced by `_`. The name SHALL be the same on every host system.

#### Scenario: Wi-Fi device
- **WHEN** a recording on the device `192.168.1.5:5555` is stopped with `pullToHost` and no `localPath`
- **THEN** it is saved as `recording-192.168.1.5_5555.mp4`, and the result gives that path

#### Scenario: USB device
- **WHEN** a recording on the device `R5CT1234ABC` is stopped with `pullToHost` and no `localPath`
- **THEN** it is saved as `recording-R5CT1234ABC.mp4`

#### Scenario: Path given by the caller
- **WHEN** `screen_record_stop` is called with `pullToHost` and a `localPath`
- **THEN** the recording is saved at that path, unchanged
