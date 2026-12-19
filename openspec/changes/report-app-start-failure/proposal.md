# Proposal

## Why

With a scrcpy session open, `app_start` answers "App started" for any well-formed package name, even a misspelled one, because scrcpy never replies to the launch request. An agent then carries on as if the app were open (issue #110, item 3).

Reproduced on a Galaxy A04e (Android 14): `com.android.setings` (misspelled) and `com.android.systemui` (no screen to launch) both returned a success while the home screen stayed in front. Without a session, the same calls return an error.

## What Changes

- With a session, `app_start` checks that the package has an activity to launch before it asks scrcpy to launch it, and returns an error when there is none.
- The check accepts the three kinds of entry point that scrcpy can launch: regular launcher apps, apps that only declare an info entry point (Samsung's Device care), and Android TV apps. Checking only for regular launcher apps would break launches that work today.
- Without a session, and for `+` launches, `app_start` accepts the same three kinds. Today it refuses the last two, so the same package starts or fails depending on whether a session is open.
- The error names the package and suggests `app_list` to find the right name.

Out of scope:

- Confirming that the app reached the foreground. `app_current` does that.
- Devices that cannot list a package's activities (before Android 7). They keep today's behaviour.
- The other items of issue #110.

## Capabilities

### New Capabilities

- `app-launch`: starting an app by package name, including which apps can be started and how a failed start is reported.

### Modified Capabilities

None.

## Impact

- Code: the `app_start` handler and its launch helpers in `src/tools/apps.ts`.
- Tests: `tests/apps.test.ts`, `tests/app-start.test.ts` and `tests/integration/apps.test.ts`.
- Docs: `skills/android-automation/SKILL.md`.
- API: input and output schemas do not change. Calls that used to return a false success now return `isError: true`, in the error format the tool already uses.
- Speed: a launch with a session takes one more adb call, about 80 ms on the A04e.
- Dependencies: none.
