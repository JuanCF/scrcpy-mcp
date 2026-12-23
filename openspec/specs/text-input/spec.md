# text-input Specification

## Purpose

Lets an agent enter text into the focused field of the device, from a word to several paragraphs, without part of a long text being lost.

## Requirements

### Requirement: Long text is entered whole
When a session is active and the device runs Android 7 or later, `input_text` SHALL enter text of more than 100 bytes in UTF-8 into the focused field complete and in order, by pasting it.

#### Scenario: Text just over the limit
- **WHEN** a session is active, a text field has focus and `input_text` is called with accented text of 101 bytes
- **THEN** the field holds exactly that text and the result is a success with source `scrcpy`

#### Scenario: Accented paragraph longer than one scrcpy message
- **WHEN** a session is active, a text field has focus and `input_text` is called with a Spanish paragraph of 320 bytes
- **THEN** the field holds exactly that paragraph and the result is a success with source `scrcpy`

#### Scenario: Several thousand bytes
- **WHEN** a session is active, a text field has focus and `input_text` is called with 3,000 bytes of accented text
- **THEN** the field holds exactly that text

#### Scenario: Several lines, opening marks and emoji
- **WHEN** a session is active, a multi-line text field has focus and `input_text` is called with more than 100 bytes of text that contains line breaks, `¿`, `¡` and an emoji
- **THEN** the field holds exactly that text

#### Scenario: Long plain ASCII text
- **WHEN** a session is active and `input_text` is called with 1,000 ASCII characters
- **THEN** the text is pasted and the result is a success with source `scrcpy`

#### Scenario: Android version cannot be read
- **WHEN** a session is active, the device runs Android 7 or later, reading its version fails or does not answer within 2 s, and `input_text` is called with accented text of 102 bytes
- **THEN** the text is pasted without waiting longer for the version, and the result is a success with source `scrcpy`

### Requirement: Text that is too long is refused
When a session is active, `input_text` SHALL return an error for text of more than 262,130 bytes in UTF-8, and SHALL NOT enter any of it or change the device clipboard.

#### Scenario: One byte too many
- **WHEN** a session is active and `input_text` is called with 262,131 bytes of text
- **THEN** the result is an error that gives the length and the limit, and nothing is sent to the device

### Requirement: Short text leaves the clipboard alone
When a session is active, `input_text` SHALL type text of up to 100 bytes in UTF-8 and SHALL NOT change the device clipboard.

#### Scenario: Text of exactly 100 bytes
- **WHEN** a session is active and `input_text` is called with accented text of 100 bytes
- **THEN** the text is typed, and the clipboard holds what it held before

#### Scenario: Few characters but more than 100 bytes
- **WHEN** a session is active and `input_text` is called with 51 letters `ñ`, which are 102 bytes
- **THEN** the text is pasted

### Requirement: The caller is told that the clipboard was replaced
The result message of `input_text` SHALL say when the text was pasted and that it replaced the device clipboard. The tool description SHALL say from what length text is pasted.

#### Scenario: Message after a paste
- **WHEN** `input_text` pastes a text
- **THEN** the message says that the text was pasted and that it replaced the clipboard

#### Scenario: Message after typing
- **WHEN** `input_text` types a text
- **THEN** the message says that the text was typed and does not mention the clipboard

### Requirement: Text that cannot be pasted is typed
When a session is active and the device reports a version older than Android 7, `input_text` SHALL type text of up to 300 bytes in UTF-8 through the session and SHALL enter longer text through ADB. When the message cannot be sent, `input_text` SHALL enter the text through ADB. In these cases it SHALL NOT report that the text was pasted.

#### Scenario: Accented text on Android older than 7
- **WHEN** a session is active, the device runs Android 6 and `input_text` is called with 200 bytes of accented text
- **THEN** the text is typed through the session, the clipboard is not changed and the result has source `scrcpy`

#### Scenario: Long text on Android older than 7
- **WHEN** a session is active, the device runs Android 6 and `input_text` is called with 400 ASCII characters
- **THEN** the text goes through ADB, the clipboard is not changed and the result has source `adb`

#### Scenario: ADB cannot type the text either
- **WHEN** the text cannot be pasted, and ADB fails to type it
- **THEN** the result is marked as an error
