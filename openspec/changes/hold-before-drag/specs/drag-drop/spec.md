# Spec Delta

## Purpose

Lets an agent pick up an item on the device screen and drop it at another point, the way a person does by pressing, holding and dragging.

## ADDED Requirements

### Requirement: The item is picked up before it moves
`drag_drop` SHALL keep the touch still at the start point for longer than the long-press time set on the device before it moves towards the end point. This SHALL hold with a scrcpy session, and without one on Android 8.0 and later.

#### Scenario: Default duration, with a session
- **WHEN** a session is active and `drag_drop` is called without a duration, from a home screen icon to an empty cell
- **THEN** the icon ends up in that cell

#### Scenario: Default duration, without a session
- **WHEN** no session is active and `drag_drop` is called without a duration, from a home screen icon to an empty cell
- **THEN** the icon ends up in that cell

#### Scenario: Longer long-press time
- **WHEN** the long-press time on the device is set to 1000 ms and `drag_drop` is called
- **THEN** the touch stays still for more than 1000 ms before it moves

#### Scenario: Long-press time that cannot be read
- **WHEN** the device has no long-press time set, or it cannot be read, and `drag_drop` is called
- **THEN** the touch stays still for more than 500 ms before it moves

### Requirement: The duration is the time spent moving
The `duration` of `drag_drop` SHALL NOT include the time the touch stays still at the start point.

#### Scenario: Duration shorter than the long-press time
- **WHEN** `drag_drop` is called with a duration of 100 ms on a device with a long-press time of 500 ms
- **THEN** the touch stays still for more than 500 ms, then moves, and is released at the end point

### Requirement: A swipe does not hold
`swipe` SHALL start moving without waiting for the long-press time, so that it scrolls and does not pick up items.

#### Scenario: Swipe over an item
- **WHEN** a session is active and `swipe` is called with its start point on a home screen icon
- **THEN** the icon stays in its cell
