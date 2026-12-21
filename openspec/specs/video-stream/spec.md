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
