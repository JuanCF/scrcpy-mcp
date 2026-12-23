# shell-commands Specification

## Purpose

Lets an agent run a shell command on the device with a time limit it can choose, without losing the output of a command that reaches it.

## Requirements

### Requirement: The caller can set the time limit
`shell_exec` SHALL accept an optional time limit in whole seconds, from 1 to 600, and SHALL use 30 seconds when none is given. The tool description SHALL state the default.

#### Scenario: Command longer than the default
- **WHEN** a command that takes 45 seconds is run with a limit of 60 seconds
- **THEN** the result has its full output and its exit status

#### Scenario: No limit given
- **WHEN** a command that does not end is run without a limit
- **THEN** the call returns after about 30 seconds

#### Scenario: Limit out of range
- **WHEN** the limit is 0 or more than 600
- **THEN** the call is rejected and the command is not run

### Requirement: A command that times out returns its output so far
When a command reaches its limit, `shell_exec` SHALL return what the command had printed, SHALL mark the result as timed out with no exit status, and SHALL NOT report it as a tool error. The text SHALL state the limit and that the command may still be running on the device.

#### Scenario: Output before the limit
- **WHEN** a command prints a line and then runs past its limit
- **THEN** the result contains that line, says that the command timed out and after how long, and has a null exit status

#### Scenario: Nothing printed
- **WHEN** a command prints nothing and runs past its limit
- **THEN** the result says that the command timed out

#### Scenario: Long output
- **WHEN** a command that timed out had printed more than `maxOutputChars` characters
- **THEN** the output is cut as for any other command, and the time-out notice is still shown

### Requirement: Other results are not marked as timed out
`shell_exec` SHALL mark a result as timed out only when the command reached its limit.

#### Scenario: Command that fails
- **WHEN** a command exits with status 1 within its limit
- **THEN** the result has its output and exit status 1, and is not marked as timed out

#### Scenario: Device out of reach
- **WHEN** adb cannot reach the device
- **THEN** the result is an error with adb's reason
