# Tasks

## 1. Errors that say what happened, and transfers

- [x] 1.1 Start a feature branch from an up-to-date `main` and verify with `git status` that only this change's files are new
- [x] 1.2 In `tests/adb.test.ts`, add tests of `execAdb()` with a real child process in place of adb. Cover: a time-out (partial stdout and stderr, `timedOut`, the limit in the message), exit status 1 (output kept, not timed out), a missing binary, and that `cause` is kept. Verify that they fail against the current code
- [x] 1.3 Add `AdbError` in `src/utils/adb.ts` and throw it from `execAdb()`; verify that the tests of 1.2 and the rest of `npm run test` pass
- [x] 1.4 Add tests that call the registered `file_push`, `file_pull`, `app_install` and `screen_record_stop` handlers with `execAdb` mocked, and check that each passes the 10-minute limit, and that a time-out gives an error that says so. For `screen_record_stop`, also check that the pull can be tried again. Verify that the checks of the limit fail against the current code
- [x] 1.5 Add `TRANSFER_TIMEOUT` to `src/utils/constants.ts` and use it in the four calls; verify that the tests of 1.4 pass
- [x] 1.6 State the 10-minute limit for the four tools in `README.md` and `docs/PLAN.md`; verify by reading both against the code

## 2. shell_exec

- [x] 2.1 In `tests/shell.test.ts`, add tests through the registered handler with `execAdb` mocked. Cover: the default and a given limit reach `execAdb` in milliseconds; a time-out with output, with none, and with more than `maxOutputChars`; exit status 1 not marked as timed out; adb failing is still an error. Check that the schema rejects 0 and 601. Verify that those about the limit and the time-out fail against the current code
- [x] 2.2 Add `timeout` and `timedOut` to `src/tools/shell.ts` and return the partial output, reading stderr from `AdbError`; verify that the tests of 2.1 and `tests/schema.test.ts` pass
- [x] 2.3 Describe the limit in the tool description, `README.md` and `docs/PLAN.md`, including that the client's own limit also applies; verify by reading them against the code
- [x] 2.4 Add an integration test that runs `echo first; sleep 30` with a limit of 2 s and expects `first` and `timedOut`. On the Galaxy A04e, verify that it passes, and check with `pgrep` whether the `sleep` goes on after the time-out; write the result in design.md and correct the notice if it is wrong

## 3. file_list

- [x] 3.1 In `tests/files.test.ts`, add tests through the registered handler with `execAdb` mocked. Cover: some entries refused with messages; `?` rows with exit status 0, with the real rows of `/` as the sample; `?` as the type character; both forms together; more than 10 messages, and more than 10 of both forms combined; only `?` rows; all readable, with no warning; a missing directory; a time-out after some entries; a lost connection after some entries. Verify that those about refused entries fail against the current code
- [x] 3.2 Return partial listings with `warning` in `src/tools/files.ts`, and correct the comment above the `ls` call; verify that the tests of 3.1 and `tests/schema.test.ts` pass
- [x] 3.3 Describe the warning in the tool description and `docs/PLAN.md`; verify by reading both against the code
- [x] 3.4 On the Galaxy A04e, list `/`, `/proc/1`, `/sdcard` and a path that does not exist through `file_list`; verify that the first two give entries and a warning, the third entries only and the fourth an error, and compare the messages of `ls` with the form that design.md assumes

## 4. Check the whole

- [x] 4.1 Verify that `npm run lint`, `npx tsc --noEmit`, `npm run build` and `npm run test` pass
- [x] 4.2 On the Galaxy A04e, push and pull a file large enough to take more than 30 s each way, and verify that both succeed, that the checksums match and that the test file is removed afterwards
- [x] 4.3 Verify that `npx vitest run --config vitest.integration.config.ts` passes on the same phone, apart from the failures already known on it

## Workflow follow-up

- Open a pull request, naming the device and Android version it was tested on.
- Tick the first, second and fourth items of issue #113 once the pull request is merged.
- Archive the change.
