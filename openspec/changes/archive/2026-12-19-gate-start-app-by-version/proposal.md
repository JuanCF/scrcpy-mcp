# Proposal

## Why

With a session, `app_start` sends scrcpy's START_APP message whatever the server version (issue #111, item 2). That message exists from scrcpy 3.0 on. An older server stops on a message type it does not know, so `app_start` reports a success, no app is launched and the session is gone.

Confirmed in the scrcpy sources, not on a device: 3.0 defines START_APP as type 16 and 2.7 has no such type. In 2.7 an unknown type ends the loop that reads control messages, which shuts the server down.

## What Changes

- With a server older than 3.0, `app_start` launches the app through ADB, as it does without a session. The session stays up and the result says `source: "adb"`.
- With 3.0 and newer nothing changes.

Out of scope:

- Other control messages. `screen_on` may send a display power value that 2.x servers do not read as "on". It has not been confirmed and needs its own issue.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `app-launch`: a launch with a session goes through scrcpy only when the server supports it.

## Impact

- Code: `startAppViaScrcpy()` in `src/utils/scrcpy.ts`. The `app_start` handler already falls back to ADB when it throws.
- Tests: a new unit test for the version check.
- Docs: `docs/PLAN.md`.
- API: no change to names, schemas or messages.
- Dependencies: none.
