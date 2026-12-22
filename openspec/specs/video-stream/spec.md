# video-stream Specification

## Purpose

Lets a person watch the device screen in a window, or in any MJPEG client, for as long as the stream runs and whatever happens to the session behind it.

## Requirements

### Requirement: A stream has at most one viewer window
Starting the video stream of a device SHALL close the viewer window that an earlier stream of that device opened, also when the earlier session's connection dropped.

#### Scenario: Stream started again after the connection dropped
- **WHEN** a stream's viewer is open, the cable is unplugged and plugged in again, and `start_video_stream` is called
- **THEN** one viewer window is open and it shows the current screen

### Requirement: The viewer stays open while the session restarts
The stream and its viewer window SHALL keep running when the session behind them is restarted or replaced, and SHALL show the new session's screen.

#### Scenario: Session restarted with another option
- **WHEN** a stream's viewer is open and `start_session` restarts the session to change an option
- **THEN** the same window stays open and shows the screen again once the session is up

#### Scenario: Audio turned on
- **WHEN** a stream's viewer is open and `audio_record_start` restarts the session to turn audio on
- **THEN** the same window stays open and the stream keeps its address

#### Scenario: New session after the connection dropped
- **WHEN** a stream's viewer is open, the cable is unplugged and plugged in again, and `start_session` is called
- **THEN** the same window shows the current screen

### Requirement: Stopping closes the viewer
`stop_video_stream`, `stop_session` and the server's shutdown SHALL stop the stream and close its viewer window, also when the session's connection dropped.

#### Scenario: Session stopped
- **WHEN** a stream's viewer is open and `stop_session` is called
- **THEN** the stream ends and the window closes

#### Scenario: Stream stopped after the connection dropped
- **WHEN** a stream's viewer is open, the connection dropped and `stop_video_stream` is called
- **THEN** the stream ends and the window closes

### Requirement: A stream without video is an error
`start_video_stream` SHALL return an error that says why there is no picture and how to get one, instead of a URL, when the device's session has no video or nothing is decoding it.

#### Scenario: The device gives no video
- **WHEN** `start_video_stream` is called and the session has no video, for example because the device has no usable H.264 encoder
- **THEN** it returns an error that says so and suggests `screenshot`, and no stream or viewer is opened

#### Scenario: The decoder is not running
- **WHEN** `start_video_stream` is called and the session has video but its decoder could not start or has exited
- **THEN** it returns an error that names ffmpeg and tells the caller to call `stop_session` and start the stream again

#### Scenario: A stream is already open
- **WHEN** a stream is open for the device and a new `start_video_stream` fails because there is no video
- **THEN** the open stream and its viewer are left as they were

#### Scenario: No frame yet
- **WHEN** `start_video_stream` is called, the decoder is running and no frame has arrived yet
- **THEN** the stream starts, and shows the picture when the first frame arrives

### Requirement: A viewer that stops reading does not use up memory
The stream SHALL NOT queue a frame for a client while the data waiting to be sent to it has reached the write buffer limit (at most 64 KB), so no more than that limit plus one frame ever waits. Besides that, the server SHALL keep at most one frame per client, the last one it queued. Every other client SHALL get the newest frame each time the stream sends, about 30 times a second. A frame that is replaced before then MAY be skipped.

#### Scenario: One client stops reading
- **WHEN** one client of a stream stops reading and the screen keeps changing
- **THEN** the data waiting for that client stays within the buffer limit plus one frame, the server keeps at most one more frame for it, and the other clients keep up with the screen

#### Scenario: The client catches up on a still screen
- **WHEN** a client that had stopped reading reads again, and the screen no longer changes
- **THEN** the client gets the latest frame
