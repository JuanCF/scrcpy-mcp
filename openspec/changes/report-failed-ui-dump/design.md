# Design

## Context

See proposal.md for the motivation. Both tools get their XML from `dumpUiXml()` in `src/tools/ui.ts`, which runs one shell command:

```
uiautomator dump --compressed F 2>/dev/null; cat F; rm -f F
```

`execAdbShell()` returns stdout only, and rejects only on a non-zero exit. The command always exits with the status of `rm -f`, which is 0. Both handlers already turn a thrown error into an `isError: true` result.

Measured on a Galaxy A04e (SM-A042M, Android 14), running uiautomator on its own:

| Case | Exit | stdout | stderr |
|---|---|---|---|
| Normal | 0 | `UI hierchary dumped to: F` | empty |
| Path that cannot be written | 0 | `UI hierchary dumped to: F` | empty |
| Screen keeps changing | 0, after about 12 s | empty | `ERROR: could not get idle state.` |
| Another dump is running | 137 for one of the two | empty | empty |

## Goals / Non-Goals

**Goals:**
- Detect every failed dump in the one place both tools share.
- Keep a single adb call per dump.

**Non-Goals:**
- Changing `execAdbShell()` or how other tools handle stderr.
- Preventing the failures. See the proposal's out-of-scope list.

## Decisions

### Judge by the hierarchy, not by the exit status or the messages
Only a complete hierarchy proves that the dump worked: the table shows exit 0 for a failure, and the "dumped to" line for a file that was never written. Complete means a `<hierarchy>` element with its closing tag, or a self-closed one.

- *Checking the exit status*: misses the idle failure, the most likely one.
- *Looking for `ERROR` in the output*: misses a killed dump, and could reject a good dump that came with a warning.
- *Looking only for `<hierarchy`*, as the issue suggests: accepts a file that was cut off, which hides elements in the same way.

### Merge uiautomator's stderr into stdout
The command becomes:

```
uiautomator dump --compressed F 2>&1; cat F 2>/dev/null; rm -f F
```

On the A04e this returned the XML for a normal dump, the `ERROR` line for a changing screen, and `Killed` for a dump that lost to another one. `cat`'s "No such file" message is dropped because it only repeats that the dump failed and names a temporary file.

- *Reading stderr through `execAdb()`*: adb keeps the two streams apart only on devices that support its newer shell protocol. Merging on the device works the same everywhere.

### Extract the document instead of removing known lines
The XML is taken from its declaration (or `<hierarchy`, when there is none) to the end of the hierarchy. This replaces the regular expression that removes the "dumped to" line, and also drops warnings whose wording is not known in advance.

### Error message
One thrown `Error` with uiautomator's output, or "no output" when there was none, followed by the advice from the spec. The "dumped to" line is left out of that output, since it would contradict the error.

## Risks / Trade-offs

- [Agents that relied on an empty success now see an error] → This is the purpose of the change, and the format is the one these tools already use.
- [An agent that retries on a screen that never settles loses about 12 s each time] → The message offers a screenshot as the alternative, and the skill says the same.
- [Verified on one device and Android version] → The check does not depend on message wording, so a different error text still produces an error.
