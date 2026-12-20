# screen-power Specification

## Purpose

Lets an agent turn the device screen on and leave the device awake and ready for input, whether it was asleep or only its display panel was off.

## Requirements

### Requirement: Turning the screen on wakes a sleeping device
`screen_on` SHALL wake a sleeping device and turn its display panel on, whether or not a scrcpy session is active.

#### Scenario: Asleep, with a session
- **WHEN** a session is active, the device is asleep and `screen_on` is called
- **THEN** the device wakes up, its panel is on and the result is a success

#### Scenario: Asleep, without a session
- **WHEN** no session is active, the device is asleep and `screen_on` is called
- **THEN** the device wakes up, its panel is on and the result is a success

### Requirement: Turning the screen on undoes an earlier screen off
With a session, `screen_on` SHALL turn the display panel on and leave it on after `screen_off` turned it off, including when the device fell asleep in between.

#### Scenario: Panel off, device awake
- **WHEN** `screen_off` was called in the active session, the device is still awake and `screen_on` is called
- **THEN** the panel turns on and stays on

#### Scenario: Panel off, device asleep
- **WHEN** `screen_off` was called in the active session, the device then fell asleep and `screen_on` is called
- **THEN** the device wakes up, and the panel turns on and stays on

### Requirement: A screen that is already on stays on
`screen_on` SHALL leave the device awake with its panel on when that is already its state.

#### Scenario: Already on, with a session
- **WHEN** a session is active, the device is awake with its panel on and `screen_on` is called
- **THEN** the device stays awake with its panel on and the result is a success
