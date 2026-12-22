# Spec Delta

## ADDED Requirements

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
The stream SHALL NOT queue new frames for a client that has not taken the previous ones, and other clients SHALL keep getting every new frame.

#### Scenario: One client stops reading
- **WHEN** one client of a stream stops reading and the screen keeps changing
- **THEN** the data held for that client stays at a few frames at most, and the other clients keep up with the screen

#### Scenario: The client catches up on a still screen
- **WHEN** a client that had stopped reading reads again, and the screen no longer changes
- **THEN** the client gets the latest frame
