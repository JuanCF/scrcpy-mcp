# Tasks

## 1. Unit tests on Windows, and the bug seen there

- [x] 1.1 Start a feature branch from an up-to-date `main` and verify with `git status` that only this change's files are new
- [x] 1.2 In `.github/workflows/ci.yml`, replace the `test` job with the matrix job `unit-test` (Linux and Windows, `fail-fast: false`, a time limit) and a `test` job that runs always and succeeds only if `unit-test` did. Verify that `integration-test` still needs `test` and that the four names the rules of `main` require are still reported
- [x] 1.3 Add the tests that design.md describes, without the fix: in `tests/audio.test.ts` a clip of a Wi-Fi serial and one of an IPv6 serial, and in a file with `execAdb` replaced the default recording name of a Wi-Fi, an IPv6 and a USB serial, and a given `localPath`. Verify on Linux that those about Wi-Fi and IPv6 names fail and the others pass
- [x] 1.4 With the user's approval, push the branch and open a draft pull request, so that CI runs on Windows without the fix. Verify that the new tests fail there and that `test` fails with them. Write in design.md what Windows does with one colon and with several, and correct the text there and in proposal.md if it is wrong
- [x] 1.5 List every other test that fails on Windows and show the list to the user before changing any; then handle each as design.md says. Verify that only the tests of 1.3 still fail on Windows
- [x] 1.6 Say in `docs/CONTRIBUTING.md` that the unit tests run on Linux and Windows, and that a test that cannot run on Windows is skipped there; verify by reading it against the workflow

## 2. Safe names

- [x] 2.1 Add `serialForFileName()` in `src/utils/file-names.ts` with its own test: USB, `emulator-5554`, IPv4 with a port, IPv6 with a zone, and an mDNS serial such as `adb-R5CT1234ABC-a1b2c3._adb-tls-connect._tcp`, which stays as it is. Add the module to the structure in `AGENTS.md`. Verify that the test passes
- [x] 2.2 Use it in `createClipSink()` and for the default target of `screen_record_stop`; verify that the tests of 1.3 pass on Linux, and with `grep` that no other host file name is built from a serial
- [x] 2.3 State the default name in the description of the `localPath` input of `screen_record_stop`; verify by reading it against the code

## 3. Check the whole

- [x] 3.1 Verify that `npm run lint`, `npx tsc --noEmit`, `npm run build` and `npm run test` pass
- [x] 3.2 On the Galaxy A04e connected over Wi-Fi to the Linux host, make a recording with `pullToHost` and no `localPath`, and capture a clip. Verify that the recording has the new name and plays, that the clip is returned, and that no file of it is left in the temporary folder
- [x] 3.3 With the user's approval, push the fix; verify that `unit-test` passes on Linux and Windows, that `test` passes, and that the log of the Windows job shows that the clip tests ran

## 4. Require the two unit test checks by name

- [x] 4.1 The owner of the repository replaces `test` with `unit-test (ubuntu-latest)` and `unit-test (windows-latest)` in the rules of `main`; verify with the GitHub API
- [x] 4.2 Remove the `test` job of 1.2, let `integration-test` need `unit-test`, and correct design.md and proposal.md. Verify that CI reports every check that the rules require, and that all pass

## Workflow follow-up

- Mark the pull request as ready, saying what was tested on Windows and what was not.
- Tick the Wi-Fi item of issue #113 once the pull request is merged.
- Archive the change.
