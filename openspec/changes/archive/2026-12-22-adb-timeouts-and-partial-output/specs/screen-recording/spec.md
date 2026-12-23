# Spec Delta

## ADDED Requirements

### Requirement: A large recording can be pulled to the host
`screen_record_stop` SHALL let the copy of the recording to the host run for up to 10 minutes. A copy that reaches the limit SHALL be reported as timed out, and the recording SHALL stay on the device.

#### Scenario: Copy longer than 30 seconds
- **WHEN** a recording that takes 2 minutes to copy is stopped with `pullToHost`
- **THEN** the file is saved on the host and the result is a success

#### Scenario: Copy that reaches the limit
- **WHEN** the copy has not finished after 10 minutes
- **THEN** the result is an error that says it timed out, and the file is still on the device
