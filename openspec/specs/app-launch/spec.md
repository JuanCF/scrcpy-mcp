# app-launch Specification

## Purpose

Lets an agent start an app by its package name, and tell a launch that was requested from one that could not happen because the package has nothing to launch.

## Requirements

### Requirement: A package that cannot be launched is reported as an error
`app_start` SHALL return an error result, and SHALL NOT report a success, when the device reports no launchable activity for the package, whether or not a scrcpy session is active.

#### Scenario: Misspelled package with a session
- **WHEN** a session is active and `app_start` is called with a package that is not installed
- **THEN** the result is marked as an error and no launch is requested

#### Scenario: Installed package without a launchable activity, with a session
- **WHEN** a session is active and `app_start` is called with an installed package that has no launchable activity
- **THEN** the result is marked as an error and no launch is requested

#### Scenario: Misspelled package without a session
- **WHEN** no session is active and `app_start` is called with a package that is not installed
- **THEN** the result is marked as an error and no launch is requested

### Requirement: The error helps find the right package
The error for a package without a launchable activity SHALL name the package and SHALL point to `app_list` for the installed package names.

#### Scenario: Misspelled package
- **WHEN** `app_start` fails because `com.android.setings` has no launchable activity
- **THEN** the error message contains `com.android.setings` and mentions `app_list`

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

### Requirement: Launching an app keeps the session of an older server
`app_start` SHALL NOT end the active session when the scrcpy server is older than 3.0, which cannot launch apps itself. It SHALL launch the app through ADB instead.

#### Scenario: Server older than 3.0
- **WHEN** a session is active with a scrcpy 2.7 server and `app_start` is called with a launchable package
- **THEN** the app is launched, the result is a success with source `adb`, and the session is still active

#### Scenario: Server 3.0
- **WHEN** a session is active with a scrcpy 3.0 server and `app_start` is called without a `+` prefix for a launchable package
- **THEN** the app is launched through scrcpy and the result is a success with source `scrcpy`
