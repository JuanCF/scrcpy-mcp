# app-install Specification

## Purpose

Lets an agent install an APK file from the host on the device, whatever its size.

## Requirements

### Requirement: Large APKs can be installed
`app_install` SHALL let an installation, including the copy of the APK, run for up to 10 minutes.

#### Scenario: Installation longer than 30 seconds
- **WHEN** an APK that takes 2 minutes to copy and install is installed
- **THEN** the installation completes and the result is a success

#### Scenario: Installation that reaches the limit
- **WHEN** an installation has not finished after 10 minutes
- **THEN** the result is an error that says it timed out and after how long
