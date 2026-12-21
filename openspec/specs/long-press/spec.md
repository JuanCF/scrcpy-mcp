# long-press Specification

## Purpose

Lets an agent press and hold at a point on the device screen long enough for the device to treat it as a long press, the way a person does to open an item's menu or select it.

## Requirements

### Requirement: The default hold is longer than the device's long-press time
When `long_press` is called without a duration, it SHALL hold the touch still for longer than the long-press time set on the device, with and without a scrcpy session.

#### Scenario: Default duration, with a session
- **WHEN** a session is active, the long-press time on the device is 500 ms and `long_press` is called without a duration on a home screen icon
- **THEN** the icon's menu opens and the app does not start

#### Scenario: Default duration, without a session
- **WHEN** no session is active, the long-press time on the device is 500 ms and `long_press` is called without a duration on a home screen icon
- **THEN** the icon's menu opens and the app does not start

#### Scenario: Longer long-press time
- **WHEN** the long-press time on the device is set to 1000 ms and `long_press` is called without a duration on a home screen icon, with or without a session
- **THEN** the touch stays still for more than 1000 ms and the icon's menu opens

### Requirement: A long-press time that cannot be read does not stop the press
When the device has no long-press time set, the setting is not a positive number, or it cannot be read in time, `long_press` without a duration SHALL still send the press and SHALL hold for more than 500 ms.

#### Scenario: Setting missing
- **WHEN** `settings get secure long_press_timeout` returns `null` and `long_press` is called without a duration
- **THEN** the press is sent and the touch stays still for more than 500 ms

#### Scenario: Setting cannot be read
- **WHEN** reading the long-press time fails or does not answer within 2 s, and `long_press` is called without a duration
- **THEN** the press is sent without waiting longer for the setting, and the touch stays still for more than 500 ms

### Requirement: An explicit duration is sent as given
When `long_press` is called with a duration, it SHALL hold for exactly that duration and SHALL NOT read the device's long-press time. The `duration` description SHALL say that a value at or below the device's long-press time can act as a tap.

#### Scenario: Explicit duration
- **WHEN** `long_press` is called with a duration of 500 ms
- **THEN** the touch is held for 500 ms and the long-press setting is not read

### Requirement: The result gives the hold that was sent
The success message of `long_press` SHALL state the hold that was actually sent, whether it came from the caller or from the device's long-press time.

#### Scenario: Message for a default call
- **WHEN** the long-press time on the device is 500 ms and `long_press` is called without a duration
- **THEN** the message says the press lasted 600 ms
