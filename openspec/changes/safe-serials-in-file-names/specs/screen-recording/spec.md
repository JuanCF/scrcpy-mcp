# Spec Delta

## ADDED Requirements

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
