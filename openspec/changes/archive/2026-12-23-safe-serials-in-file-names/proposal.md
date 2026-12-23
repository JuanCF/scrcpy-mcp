# Proposal

## Why

A device connected over Wi-Fi has a serial such as `192.168.1.5:5555`, and two tools put it unchanged in the name of a file on the host. On Windows a colon is not allowed in a file name, so `audio_capture` and `screen_record_stop` with `pullToHost` and no `localPath` do not produce the file they should. This is the last item of issue #113 about platform differences. It was found by reading the code, and CI on Windows then showed it: a recording from a Wi-Fi device is reported as saved, but the file is empty and has a shortened name. With an IPv6 serial, which has several colons, no file is written.

Nothing would have caught it: CI runs the unit tests on Linux only, although some of them already have branches for Windows.

## What Changes

- File names that the server builds from a serial keep its letters, digits, dots, dashes and underscores. Any other character becomes `_`, so the recording above is saved as `recording-192.168.1.5_5555.mp4`.
- The name is the same on every system. On Linux and macOS, the default name of a recording pulled from a Wi-Fi device therefore changes from `recording-192.168.1.5:5555.mp4`. USB serials give the same names as before.
- CI runs the unit tests on Windows as well as on Linux, and a pull request needs both to pass.

Out of scope:

- A `localPath` given by the caller. It is used as it is, colon included.
- Integration tests on Windows. They need a device or an emulator.
- The other open item of #113: long text in `input_text`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `audio-capture`: adds that a clip can be captured whatever characters the device's serial has.
- `screen-recording`: adds the default name of a recording pulled to the host.

The existing requirements of both do not change.

## Impact

- Code: `src/utils/audio.ts`, `src/tools/vision.ts` and a small new module in `src/utils/`.
- API: no change to inputs or outputs. The default `localPath` that `screen_record_stop` reports is different for Wi-Fi devices.
- CI: `.github/workflows/ci.yml`. The rules of `main` require `unit-test (ubuntu-latest)` and `unit-test (windows-latest)` instead of `test`.
- Tests: `tests/audio.test.ts`, a test of the default recording name, and any existing test that turns out not to work on Windows.
- Docs: `AGENTS.md`, `docs/CONTRIBUTING.md`.
- Dependencies: none.
