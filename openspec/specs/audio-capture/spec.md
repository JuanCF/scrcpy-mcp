# audio-capture Specification

## Purpose

Lets a caller record, clip or listen to the device's audio on the host, and trust that a reported recording is being written and that a capture holds the sound of the moment it was asked for.

## Requirements

### Requirement: A recording starts only if its file can be written
`audio_record_start` SHALL return an error that names the path and the reason when the output file cannot be written there, and SHALL then leave the device's session as it was.

#### Scenario: The folder does not exist
- **WHEN** no recording is in progress for the device and `audio_record_start` is called with a path in a folder that does not exist
- **THEN** it returns an error that names the folder, and no recording is in progress

#### Scenario: Bad path while a recording is in progress
- **WHEN** a recording is in progress for the device and `audio_record_start` is called with a path that cannot be written
- **THEN** it returns an error, and the recording in progress goes on

#### Scenario: The path is a folder
- **WHEN** `audio_record_start` is called with the path of an existing folder
- **THEN** it returns an error that says the path is a folder

#### Scenario: No permission to write
- **WHEN** `audio_record_start` is called with a path in a folder, or of an existing file, that the server may not write to
- **THEN** it returns an error that says the path is not writable

#### Scenario: The session is not restarted for a bad path
- **WHEN** a session without audio is running and `audio_record_start` is called with a path that cannot be written
- **THEN** it returns the error and the same session keeps running without audio

### Requirement: The format decides how a recording is written
A recording SHALL be written in the requested `format`, whatever the extension of the file name, and SHALL keep the file name it was given.

#### Scenario: No extension
- **WHEN** a recording with format `wav` is made to a path with no extension
- **THEN** `audio_record_stop` reports success and the file at that path is a WAV file

#### Scenario: Extension of another format
- **WHEN** a recording with format `opus` is made to a path that ends in `.wav`
- **THEN** `audio_record_stop` reports success and the file at that path is an Ogg Opus file

### Requirement: A capture starts with the sound of that moment
A clip, a recording and a playback SHALL NOT contain audio that the server had read from the device's connection before they started, however long the session ran before without any of them. Audio still on its way at that moment, sent by the device but not yet read by the server, MAY be included.

#### Scenario: Clip after an idle minute
- **WHEN** a session with audio has run for a minute with no audio use, and a 5 s clip is captured
- **THEN** the clip holds about 5 s of audio, and none from the idle minute except what was still on its way when it started

#### Scenario: Recording after an earlier one
- **WHEN** a recording is stopped and another is started a minute later in the same session
- **THEN** the second file holds no audio from before it was started, except what was still on its way at that moment

#### Scenario: Playback after an idle minute
- **WHEN** a session with audio has run for a minute with no audio use, and `start_audio_stream` is called
- **THEN** the host plays the current sound, and none from the past minute except what was still on its way when it started

### Requirement: A capture starts on a whole sample
The audio a clip, a recording or a playback receives SHALL start at the first byte of a stereo sample, whenever it joins the stream.

#### Scenario: Joining in the middle of a sample
- **WHEN** a clip starts while the audio received so far ends in the middle of a sample
- **THEN** the clip starts with the next whole sample, and the left and right channels are not swapped

#### Scenario: Joining a running recording
- **WHEN** a clip starts while a recording is in progress
- **THEN** the clip starts on a whole sample and the recording loses no audio

### Requirement: A clip can be captured from any device
`audio_capture` SHALL work whatever characters the device's serial has, on every host system the server runs on, and SHALL delete the temporary file of the capture. When the host does not let it delete that file, the file MAY stay there, and the clip SHALL still be returned.

#### Scenario: Wi-Fi device on Windows
- **WHEN** the server runs on Windows, a clip is captured from the device `192.168.1.5:5555` and its temporary file can be deleted
- **THEN** the clip is returned, and no file of that capture is left in the temporary folder, not even an empty one

#### Scenario: IPv6 device
- **WHEN** a clip is captured from the device `[fe80::1]:5555`
- **THEN** the clip is returned

#### Scenario: The temporary file cannot be deleted
- **WHEN** a clip has been captured and the host refuses to delete its temporary file
- **THEN** the clip is returned
