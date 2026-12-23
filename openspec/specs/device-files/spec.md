# device-files Specification

## Purpose

Lets an agent copy files between the host and the device, whatever their size, and see what a directory on the device holds.

## Requirements

### Requirement: Large files can be copied
`file_push` and `file_pull` SHALL let a copy run for up to 10 minutes.

#### Scenario: Copy longer than 30 seconds
- **WHEN** a file that takes 2 minutes to copy is pushed or pulled
- **THEN** the copy completes and the result is a success

#### Scenario: Copy that reaches the limit
- **WHEN** a copy has not finished after 10 minutes
- **THEN** the result is an error that says it timed out and after how long

### Requirement: A directory is listed even if some entries cannot be read
When some entries of a directory cannot be read, `file_list` SHALL return the ones that can, with a warning that says how many problems there were and gives the names of the refused entries and the device's messages, at most 10 in all. Refused entries SHALL NOT be among the returned entries or in their count.

#### Scenario: Some entries refused
- **WHEN** `/` is listed on a device that is not rooted and some entries are refused
- **THEN** the result has the readable entries and a warning that names refused ones

#### Scenario: Entries refused without an error from the device
- **WHEN** the device lists the directory successfully but shows some entries without their details
- **THEN** the result has the other entries and a warning that names those ones

#### Scenario: Many problems
- **WHEN** there are more than 10 refused names and messages together
- **THEN** the warning gives the total and 10 of them

#### Scenario: Everything readable
- **WHEN** every entry of the directory can be read
- **THEN** the result has no warning

### Requirement: A failed listing is an error
`file_list` SHALL return an error when the device fails without listing anything, when the listing timed out, or when adb itself failed. A listing that has only names of refused entries SHALL NOT be an error.

#### Scenario: Missing directory
- **WHEN** a path that does not exist is listed
- **THEN** the result is an error with the device's message

#### Scenario: Only refused entries
- **WHEN** the device lists the directory and every entry in it is refused
- **THEN** the result has no entries, a count of 0 and a warning that names the refused ones, and is not an error

#### Scenario: Connection lost
- **WHEN** the device disconnects after part of the listing has arrived
- **THEN** the result is an error, not a partial listing
