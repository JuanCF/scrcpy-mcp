# Spec Delta

## ADDED Requirements

### Requirement: Launching an app keeps the session of an older server
`app_start` SHALL NOT end the active session when the scrcpy server is older than 3.0, which cannot launch apps itself. It SHALL launch the app through ADB instead.

#### Scenario: Server older than 3.0
- **WHEN** a session is active with a scrcpy 2.7 server and `app_start` is called with a launchable package
- **THEN** the app is launched, the result is a success with source `adb`, and the session is still active

#### Scenario: Server 3.0
- **WHEN** a session is active with a scrcpy 3.0 server and `app_start` is called without a `+` prefix for a launchable package
- **THEN** the app is launched through scrcpy and the result is a success with source `scrcpy`

## MODIFIED Requirements

### Requirement: The same apps can be launched with and without a session
`app_start` SHALL treat a package as launchable when it declares a main activity in the launcher, info or leanback launcher category, with a session, without one, and for `+` launches.

#### Scenario: Regular app with a session
- **WHEN** a session is active with scrcpy 3.0 or newer and `app_start` is called without a `+` prefix for a package with a launcher activity
- **THEN** the app is launched through scrcpy and the result is a success with source `scrcpy`

#### Scenario: App with only an info activity
- **WHEN** the package has a main activity in the info category and none in the launcher category
- **THEN** the app is launched and the result is a success, with or without a session

#### Scenario: Android TV app
- **WHEN** the package has a main activity only in the leanback launcher category
- **THEN** the app is launched and the result is a success, with or without a session

#### Scenario: Clean start of an app without a launcher activity
- **WHEN** `app_start` is called with a `+` prefix for a package whose only main activity is in the info or leanback launcher category
- **THEN** the app is force-stopped and launched in a fresh task, and the result is a success

#### Scenario: Several activities in one category
- **WHEN** the package has more than one main activity in the category used
- **THEN** one of the package's own activities is launched, not the system's app chooser

### Requirement: Devices that cannot be checked can still launch apps
When the device cannot say which activities a package has, `app_start` SHALL still request the launch instead of returning an error for that reason.

#### Scenario: Check not supported, with a session
- **WHEN** a session is active with scrcpy 3.0 or newer, the device does not support the activity query and `app_start` is called without a `+` prefix
- **THEN** the launch is requested through scrcpy

#### Scenario: Check not supported, without a session
- **WHEN** no session is active and the device does not support the activity query
- **THEN** the launch is requested through ADB
