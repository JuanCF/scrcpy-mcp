# Design

## Context

See proposal.md for the motivation. `app_start` has two paths in `src/tools/apps.ts`:

- With a session and no `+`: `startAppViaScrcpy()` writes START_APP to the control socket and resolves. The scrcpy server only logs a failure.
- Otherwise: `startAppViaAdb()` finds the launcher activity with `cmd package resolve-activity`, then runs `am start` and checks its error output. It uses monkey where `resolve-activity` is missing.

Measured on a Galaxy A04e (SM-A042M, Android 14) with the current code:

| Package | With a session | Actually opened | Without a session |
|---|---|---|---|
| `com.android.settings` | success | yes | success |
| `com.android.setings` (misspelled) | success | no | error |
| `com.android.systemui` (nothing to launch) | success | no | error |
| `com.samsung.android.lool` (info only) | success | yes | error |
| `com.android.traceur` (info and leanback) | success | yes | error |

For the two failures the server logged `No app found for package "com.android.setings"` and `Cannot create launch intent for app com.android.systemui`.

## Goals / Non-Goals

**Goals:**
- One lookup that decides what can be launched, shared by both paths.
- Keep scrcpy as the launch mechanism when a session is open.

**Non-Goals:**
- Changing `startAppViaScrcpy()` or the control protocol.
- Waiting for the app to be drawn.

## Decisions

### Look the activity up before sending START_APP
The handler runs the lookup first. With no activity it returns the error. With one, it sends START_APP as today, and if that throws, the ADB fallback reuses the activity already found.

- *Watching the server log for the warning*: depends on scrcpy's wording, and since a successful launch logs nothing, every launch would have to wait for a time limit.
- *Checking the foreground app afterwards*: needs the same kind of wait, and a splash screen or permission dialog from another package would look like a failure.
- *Always launching through `am start`*: gives a real reply, but gives up the session path, which works for every package that has something to launch.

### Accept the launcher, info and leanback launcher categories, in that order
scrcpy launches what Android's `getLaunchIntentForPackage()` returns, which covers the info and launcher categories, and then tries leanback. Accepting fewer would reject the last two apps in the table, which start today. The issue suggests launcher and leanback only, which would still reject `com.samsung.android.lool`.

Launcher goes first so that the ADB path keeps opening the same activity as today for regular apps. It also means one query for those apps: the lookup stops at the first category with a match. `am start` gets the category the activity was found in.

### Use `query-activities` instead of `resolve-activity`
The command becomes:

```
cmd package query-activities --brief -a android.intent.action.MAIN -c <category> <package>
```

When a package has several matching activities, `resolve-activity` answers with the system chooser: for `com.android.traceur` in the info category it returned `android/com.android.internal.app.ResolverActivity`. `query-activities` lists the package's own activities, and the lookup takes the first.

Output on the A04e, exit status 0 in both cases:

```
1 activities found:
  Activity #0:
    priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=true
    com.android.settings/.Settings
```

```
No activities found
```

`am start -n` opened both `com.samsung.android.lool` and `com.android.traceur` with the activities found this way.

### Keep "nothing to launch" apart from "could not check"
Only `No activities found` for all three categories means that there is nothing to launch. Any other output without an activity, or a failed command, means that the check is not available. Then a session sends START_APP unchecked and the ADB path uses monkey, as both do today, and the reason goes to the server log.

- *Treating every failed check as an error*: would stop all launches on devices without the command.

## Risks / Trade-offs

- [A launch with a session goes from about 3 ms to about 80 ms, and up to three queries when nothing is found] → Small next to the time an app takes to open (about 400 ms for a warm one on the A04e), and the slowest case is the one that now returns an error.
- [scrcpy may open a different activity than the one found, when a package has several] → The lookup only decides whether there is something to launch. scrcpy already chooses the activity today.
- [A launch can still fail after the check, for example if the app crashes on start] → The skill tells agents to confirm with `app_current`.
- [`query-activities` may be missing on a version that has `resolve-activity`] → It is handled as "could not check", so apps still launch.
- [No Android TV device to test on] → `com.android.traceur` has a leanback activity and no launcher one on the A04e. Its info activity is found first, so the leanback-only case is covered by unit tests.
