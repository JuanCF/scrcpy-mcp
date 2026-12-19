# ui-inspection Specification

## Purpose

Lets an agent read the UI hierarchy of the current screen and find elements in it, and tell a screen without a match from a screen that could not be read.

## Requirements

### Requirement: A failed dump is reported as an error
`ui_dump` and `ui_find_element` SHALL return an error result when the device does not produce a complete UI hierarchy, whatever exit status the device command reports.

#### Scenario: ui_dump on a screen that never becomes idle
- **WHEN** `ui_dump` is called in either format and uiautomator fails with "could not get idle state"
- **THEN** the result is marked as an error and contains no hierarchy

#### Scenario: ui_find_element on a screen that never becomes idle
- **WHEN** `ui_find_element` is called and uiautomator fails with "could not get idle state"
- **THEN** the result is marked as an error and reports no match count

#### Scenario: Dump killed by another dump
- **WHEN** uiautomator is killed before it writes the hierarchy because another dump is running
- **THEN** the result is marked as an error

#### Scenario: Incomplete hierarchy
- **WHEN** the device returns a hierarchy that is cut off before its end
- **THEN** the result is marked as an error

### Requirement: A dump error explains the failure
The error for a failed dump SHALL include the output uiautomator gave, if any, and SHALL tell the caller that the screen may be changing or another dump may be running, and that it can retry or take a screenshot instead.

#### Scenario: uiautomator printed a reason
- **WHEN** the dump fails and uiautomator printed "ERROR: could not get idle state."
- **THEN** the error message contains that text and the advice on what to try next

#### Scenario: uiautomator printed nothing
- **WHEN** the dump fails without any output
- **THEN** the error message says that there was no output and contains the advice on what to try next

### Requirement: No match is distinct from a failed dump
`ui_find_element` SHALL report a count of 0 only when the hierarchy was read and no element in it matched.

#### Scenario: Screen read, nothing matches
- **WHEN** the dump succeeds and no element matches the criteria
- **THEN** the result is a success with a count of 0 and an empty list of elements

### Requirement: Extra output does not affect a successful dump
When the device produces a complete hierarchy, the tools SHALL succeed and SHALL leave out any status or warning lines printed around it.

#### Scenario: Status line before the hierarchy
- **WHEN** uiautomator prints "UI hierchary dumped to: ..." and the hierarchy follows
- **THEN** `ui_dump` with format `xml` returns only the XML document

#### Scenario: Warning alongside a good dump
- **WHEN** uiautomator prints a warning and still produces a complete hierarchy
- **THEN** the result is a success and the warning is not in it
