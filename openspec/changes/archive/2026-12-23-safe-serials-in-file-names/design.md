# Design

## Context

See proposal.md for the motivation. The relevant state:

- Only two places build a host file name from a serial: `createClipSink()` in `src/utils/audio.ts` (a temporary file, deleted once read) and the default target of `screen_record_stop` in `src/tools/vision.ts`. `defaultRecordingPath()` for audio has no serial in it.
- What Windows does with these names, seen in the first CI run of pull request #133, without the fix:
  - One colon (`192.168.1.5:5555`): nothing fails. NTFS takes `name:rest` as an alternate data stream called `rest` on the file `name`. `screen_record_stop` reported success and left `recording-192.168.1.5` with 0 bytes. ffmpeg also finished without an error, and the folder held only `scrcpy-mcp-audio-clip-192.168.1.5`. The test stops there, so whether `collect()` returns the clip and leaves that file behind was not seen.
  - Several colons (`[fe80::1]:5555`): not a valid name. Writing the recording failed with `ENOENT`, which the tool reported, and ffmpeg exited with an error and wrote no file.
- Before this change, the rules of `main` required checks named `lint-and-build`, `test` and the two `integration-test` ones. A matrix on the `test` job would report `test (ubuntu-latest)` and `test (windows-latest)`, and `test` would never arrive, which would block every pull request until the rules change.
- The unit tests have never run on Windows in CI. About 33 of the 671 are skipped there, because they use a shell script as a fake adb or ffplay, or Unix permissions. They include the 15 of `screen_record_start` in `tests/process.test.ts`.
- Tests that need ffmpeg pass without checking anything when it is missing. The runner images do not include it; on Linux it comes from the optional package `ffmpeg-static`.

## Goals / Non-Goals

**Goals:**
- Tests that fail on Windows without the fix, not only on Linux.
- A failure on either system blocks the merge.

**Non-Goals:**
- Making the tests that are skipped on Windows run there.
- Running lint and build on Windows.

## Decisions

### One function for the name, in its own module
`serialForFileName(serial)` in `src/utils/file-names.ts` replaces `/[^A-Za-z0-9._-]/g` with `_`. Both places call it. The serial itself is not changed anywhere else: adb needs the real one.

- *Only replace on Windows*: the same device would give different names on each system, and Linux could not test it.
- *Only replace the colon*: IPv6 serials with a zone also have `%` and brackets. A list of what is allowed needs no knowledge of each system's rules.
- *Put it in `src/utils/adb.ts`*: many tests replace that module with a mock, and each would need the new function.

Two serials can give the same name only if they differ in a replaced character alone. The clip name also has a timestamp, and a recording already replaces an earlier one of the same device, so nothing more is needed.

### Tests look at the folder, not at the path
Because of alternate data streams, writing to the bad path and then reading it can succeed on Windows. A test that only does that passes with the bug. So the tests list the folder and check that it holds a file with the whole expected name and with content:

- Clip: `createClipSink()` with a Wi-Fi serial and the real ffmpeg. After `collect()`, nothing of the clip is left in the folder.
- Recording: the registered `screen_record_stop` with `execAdb` replaced by a function that writes the file where adb was told to, inside a temporary folder. It runs on Windows, unlike the tests with a shell script as adb.

The clip test fails, instead of passing without a check, when `CI` is set and ffmpeg is missing.

### A matrix job, required once per system
The matrix job is `unit-test`, on `ubuntu-latest` and `windows-latest`, with `fail-fast: false`. The rules of `main` require `unit-test (ubuntu-latest)` and `unit-test (windows-latest)` instead of `test`, and `integration-test` needs `unit-test`. The rules have to be updated when the matrix changes; a comment in the workflow says so.

- *A job `test` that sums up the matrix*: this was done first, so that the rules did not need a change. A check called `test` that runs no tests was confusing, so the owner of the repository changed the rules and the job was removed.
- *A separate Windows job that is not required*: a failure there would be easy to miss.

### Windows failures that have nothing to do with serials
The first run may show some. A test that assumes Unix is corrected or, if that makes no sense on Windows, skipped there with the reason. A fault of the server that is small is fixed here; a larger one gets its own issue, and its test is skipped with a reference to it.

## Risks / Trade-offs

- [The fix is checked on Windows with a stand-in for `adb pull`, not with a real adb and device] → The name is what was wrong, and the stand-in writes to it on NTFS. The pull request says that no real device was used on Windows.
- [The first Windows run shows many failures] → They are listed before any is fixed, so that the size of the change can be decided again.
- [Windows runners are slower, and tests with short time limits may fail now and then] → The job has its own time limit, and a test that fails only sometimes gets a longer limit, not a retry.
- [Someone relies on the old default name on Linux or macOS] → The result gives the path, and `localPath` sets any other name.
