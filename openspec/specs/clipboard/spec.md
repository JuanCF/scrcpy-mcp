# clipboard Specification

## Purpose

Lets an agent put text on the device clipboard, and tell text that was set from text that the device did not accept.

## Requirements

### Requirement: Text that was not set is reported as an error
When `clipboard_set` goes through ADB, it SHALL return an error result, and SHALL NOT report a success, unless the device's answer shows that the clipboard command worked.

#### Scenario: Device without a clipboard shell command
- **WHEN** no session is active, the device runs Android 10 or later, and its clipboard command prints an error and exits with status 0
- **THEN** the result is marked as an error

#### Scenario: Clipboard command fails
- **WHEN** no session is active, the device runs Android 10 or later, and its clipboard command exits with a non-zero status
- **THEN** the result is marked as an error

#### Scenario: No app handles the broadcast
- **WHEN** no session is active, the device runs a version older than Android 10, and no app handles the clipboard broadcast
- **THEN** the result is marked as an error

#### Scenario: ADB fallback after a scrcpy failure
- **WHEN** a session is active, sending the text through scrcpy fails, and the device has no clipboard shell command
- **THEN** the result is marked as an error

### Requirement: Devices that can set the clipboard through ADB still work
`clipboard_set` SHALL report a success with source `adb` when the device's answer shows that the clipboard command worked.

#### Scenario: Device with a clipboard shell command
- **WHEN** no session is active, the device runs Android 10 or later, and its clipboard command exits with status 0 and prints no error
- **THEN** the result is a success with source `adb`

#### Scenario: An app handles the broadcast
- **WHEN** no session is active, the device runs a version older than Android 10, and an app confirms that it set the clipboard
- **THEN** the result is a success with source `adb`

### Requirement: The error says how to set the clipboard
The error for text that was not set through ADB SHALL point to `start_session`, and SHALL include the device's error output when there is any.

#### Scenario: Device without a clipboard shell command
- **WHEN** `clipboard_set` fails because the device answered `No shell command implementation.`
- **THEN** the error message contains that text and mentions `start_session`

#### Scenario: No app handles the broadcast
- **WHEN** `clipboard_set` fails because no app handled the clipboard broadcast
- **THEN** the error message says so and mentions `start_session`
