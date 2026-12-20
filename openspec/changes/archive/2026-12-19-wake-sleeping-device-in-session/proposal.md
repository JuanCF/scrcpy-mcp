# Proposal

## Why

With a scrcpy session, `screen_on` answers "Screen turned on" but leaves a sleeping device asleep (issue #110, item 5). It only switches the display panel on, so an agent carries on with taps and screenshots on a device that is not awake. Without a session the tool does wake the device.

Reproduced on a Galaxy A04e (Android 14) in three out of three tries: the panel came on and the device stayed asleep.

## What Changes

- With a session, `screen_on` also wakes the device if it is asleep. It still switches the panel back on after `screen_off`.
- `docs/PLAN.md` says what `screen_on` sends with a session.

Out of scope:

- `screen_off`. With a session it switches the panel off and leaves the device awake, so that mirroring goes on. Without one it puts the device to sleep.
- Unlocking the device.
- Checking that the device woke up before answering. Like the other input tools, `screen_on` reports that the request was sent.
- `key_event` with `WAKEUP` after `screen_off`: the scrcpy server switches the panel off again on purpose.
- The other items of issue #110.

## Capabilities

### New Capabilities

- `screen-power`: turning the device screen on so that the device can be used, with and without a session.

### Modified Capabilities

None.

## Impact

- Code: the `screen_on` handler in `src/tools/device.ts`. The function that sends a key through the session moves from `src/tools/input.ts` to `src/utils/scrcpy.ts`, so that both tools use it.
- Tests: a new `tests/screen-on.test.ts` and a case with a session in `tests/integration/z-screen-lock.test.ts`.
- Docs: `docs/PLAN.md`.
- API: names, schemas and messages do not change.
- Dependencies: none.
