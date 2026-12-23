# Spec Delta

## ADDED Requirements

### Requirement: A clip can be captured from any device
`audio_capture` SHALL work whatever characters the device's serial has, on every host system the server runs on, and SHALL leave no file behind on the host.

#### Scenario: Wi-Fi device on Windows
- **WHEN** the server runs on Windows and a clip is captured from the device `192.168.1.5:5555`
- **THEN** the clip is returned, and no file of that capture is left in the temporary folder, not even an empty one

#### Scenario: IPv6 device
- **WHEN** a clip is captured from the device `[fe80::1]:5555`
- **THEN** the clip is returned
