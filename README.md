# scrcpy-mcp

MCP server that gives AI agents full vision and control over Android devices via ADB and scrcpy.

Connect any MCP-compatible AI assistant (Claude Code, OpenCode, Cursor, VS Code Copilot, etc.) to your Android device. The AI can see the screen, tap, swipe, type, launch apps, inspect UI elements, transfer files, and run shell commands.

[![MCP Badge](https://lobehub.com/badge/mcp/juancf-scrcpy-mcp)](https://lobehub.com/mcp/juancf-scrcpy-mcp) [![mcp.market](https://mcp.market/badge/juancf-scrcpy-mcp.svg)](https://mcp.market/server/juancf-scrcpy-mcp)

## Demo

Two unedited Claude Code sessions with scrcpy-mcp on a Samsung Galaxy A04e. The prompts are plain language and never name a tool: the agent picks the tools itself.

### Give your AI agent eyes and hands on Android (3 min)

The agent finds the phone and opens a live view of its screen. It turns on dark mode from Settings, copies a link in the browser and reads the phone's clipboard. Then it switches to Wi-Fi and keeps working after the USB cable is unplugged.

https://github.com/user-attachments/assets/c5831ed2-cec9-4ff3-aaff-e349d161c7c2

### Testing and debugging an app (7 min, with sound)

The agent installs an APK and tests its signup flow like a QA tester, reporting the bugs it finds. It finds the crash in the device logs and checks the form in landscape. Then it records the screen while it reproduces the crash, and streams and records the phone's audio on the computer.

https://github.com/user-attachments/assets/a58c8244-5ee4-4520-b981-50f4a667e26b

## Features

- **44 tools** covering screenshots, input, apps, UI automation, shell, files, clipboard, video streaming, and audio streaming/recording
- **scrcpy-first**: uses scrcpy's binary control protocol for 10-50x faster input and near-instant screenshots (~33ms)
- **ADB fallback**: interaction tools work without scrcpy — slower but always available (the audio tools `start_audio_stream`/`audio_record_start` and the video stream require scrcpy)
- **Image-returning screenshots**: the AI actually sees the screen, not just a file path
- **UI element finding**: `ui_find_element` returns tap coordinates so the AI can act on what it sees
- **Audio streaming & recording**: stream device audio to host speakers (`start_audio_stream`) or capture to `.wav`/`.opus` (`audio_record_start`)
- **Clipboard that works on Android 10+**: scrcpy bypasses the restrictions that break ADB-only solutions

## Prerequisites

### Required

| Requirement | Install | Verify |
|-------------|---------|--------|
| **Node.js 24+** | [nodejs.org](https://nodejs.org) or `nvm install` (uses [`.nvmrc`](.nvmrc)) | `node --version` |
| **ADB** (Android Platform Tools) | [developer.android.com/tools/releases/platform-tools](https://developer.android.com/tools/releases/platform-tools) | `adb version` |
| **Android device** with USB debugging (Android 11+ for audio) | Settings → Developer Options → USB Debugging | `adb devices` |

### Optional (for enhanced performance)

| Requirement | Install | Benefit |
|-------------|---------|---------|
| **scrcpy** | [github.com/Genymobile/scrcpy](https://github.com/Genymobile/scrcpy/releases) | 10-50x faster input, ~33ms screenshots |
| **ffmpeg** | `apt install ffmpeg` / `brew install ffmpeg` | Required for scrcpy video stream decoding, audio recording, and audio clip capture |
| **ffplay** | Usually packaged with ffmpeg | Required for audio playback and the MJPEG viewer window |

### Device setup

1. Enable Developer Options: **Settings → About Phone → tap "Build Number" 7 times**
2. Enable USB Debugging: **Settings → Developer Options → USB Debugging**
3. Connect device via USB
4. Accept the RSA fingerprint prompt on the device
5. Verify: `adb devices` should show your device as `device` (not `unauthorized`)

## Installation

```bash
# Run directly with npx (no install needed)
npx scrcpy-mcp

# Or install globally
npm install -g scrcpy-mcp
```

## MCP Client Configuration

### Claude Code

```bash
claude mcp add android -- npx scrcpy-mcp
```

Or add to `.mcp.json` in your project root:

```json
{
  "mcpServers": {
    "android": {
      "command": "npx",
      "args": ["scrcpy-mcp"]
    }
  }
}
```

### OpenCode

Add to `.mcp.json`:

```json
{
  "mcpServers": {
    "android": {
      "command": "npx",
      "args": ["scrcpy-mcp"]
    }
  }
}
```

### Cursor

Settings → MCP → Add Server:

```json
{
  "android": {
    "command": "npx",
    "args": ["scrcpy-mcp"]
  }
}
```

### Claude Desktop

Edit `~/.config/Claude/claude_desktop_config.json` (Linux) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "android": {
      "command": "npx",
      "args": ["scrcpy-mcp"]
    }
  }
}
```

### VS Code (GitHub Copilot)

Add to `.vscode/mcp.json`:

```json
{
  "servers": {
    "android": {
      "command": "npx",
      "args": ["scrcpy-mcp"]
    }
  }
}
```

### Customizing Environment Variables

If you need to configure custom options (such as pointing to a non-standard `scrcpy-server` path), you can add the `"env"` object to your server configuration. For example:

```json
{
  "mcpServers": {
    "android": {
      "command": "npx",
      "args": ["scrcpy-mcp"],
      "env": {
        "SCRCPY_SERVER_PATH": "C:\\path\\to\\scrcpy-server"
      }
    }
  }
}
```

*Note: only set `SCRCPY_SERVER_VERSION` if version auto-detection fails — it overrides detection, so a stale value causes the version mismatch described in [Troubleshooting](#troubleshooting). Match it to your installed scrcpy (`scrcpy --version`).*

*Note: On Windows, remember to double-escape backslashes (`\\`) in your configuration paths.*

> **OpenCode users:** OpenCode uses `"environment"` instead of `"env"` for passing environment variables to MCP servers. Replace `"env"` with `"environment"` in the example above if you're configuring scrcpy-mcp in `opencode.json`.

## Tool Reference

### Session Management

| Tool | Description |
|------|-------------|
| `start_session` | Start a scrcpy session. When active, input and screenshots use the fast path (10-50x faster). |
| `stop_session` | Stop the scrcpy session. Tools fall back to ADB. |
| `version` | Report which scrcpy-server version the session pushes and where that version was resolved from. |

`start_session` options left out keep the running session's current values. The defaults below apply only when no session is active. To return to the defaults, call `stop_session` and then `start_session`.

| Option | Default for a new session | Description |
|--------|---------------------------|-------------|
| `maxSize` | `1024` | Max video frame dimension in pixels |
| `maxFps` | `30` | Max frames per second |
| `audio` | `false` | Capture audio (see the heads-up below) |
| `audioSource` | `output` | Audio source (`output`, `playback`, `mic`, `voice-call`, …) |
| `audioDup` | `false` | Keep device playback audible with `audioSource: "playback"` (Android 13+) |
| `stayAwake` | `false` | Keep the device on for the whole session (scrcpy `--stay-awake`). Applies **only while the device is plugged in**. |
| `screenOffTimeout` | (device setting) | Screen-off timeout **in seconds** for the whole session (scrcpy `--screen-off-timeout`). Works on battery too. Needs scrcpy 2.5+. |

If a changed option would restart a session whose audio is being recorded, streamed or captured, `start_session` returns an error and leaves the session running. Stop the recording with `audio_record_stop` or the stream with `stop_audio_stream`, or wait for an audio clip to finish, before retrying. A plain `start_session` with no changed options still reuses the session without interrupting its audio.

Both screen-awake options are temporary: scrcpy restores the device's original
values when the session ends, including when a tool restarts the session to
turn audio on.

### Video Streaming

| Tool | Description |
|------|-------------|
| `start_video_stream` | Start an HTTP MJPEG video stream and open a viewer window (ffplay). Auto-starts a scrcpy session if needed. |
| `stop_video_stream` | Stop the video stream and close the viewer window. |

### Audio Streaming & Recording

> **Heads up:** Audio capture is **opt-in** and requires **Android 11+**. The default source `output` uses `REMOTE_SUBMIX`, which **mutes the device's own speakers** while capturing — the audio is moved to the host, not copied. Use `audioSource: "playback"` with `audioDup: true` (Android 13+) to keep the device audible. Recordings are saved on the **host** filesystem.

Where the device's sound ends up depends on `audioSource` and `audioDup` (session options, also accepted by `start_audio_stream`):

| Options | How the device captures audio | Device speaker | Host |
|---------|-------------------------------|----------------|------|
| `audioSource: "output"` (default) | Android routes the whole audio output to a virtual capture device (`REMOTE_SUBMIX`) instead of the speaker | Muted | Plays |
| `audioSource: "playback"` | Android's playback-capture API takes the audio apps play as media (Android 13+) | Muted for that audio | Plays |
| `audioSource: "playback"` + `audioDup: true` | The same capture, and Android keeps playing it on the device (Android 13+) | Plays | Plays |

- **`playback` only takes media, and apps can opt out.** It captures what apps play as media (music, videos), so notification sounds, ringtones and alarms stay on the device. Apps can also opt out of playback capture. Either way that audio plays on the device and never reaches the host. `output` captures the whole output, at the cost of muting the device.
- **The host lags slightly.** With `audioDup`, the host's copy travels over adb and through ffplay, so it trails the device by a fraction of a second and the two can sound like an echo when both are audible.
- The device's speaker comes back when the session ends.

| Tool | Description |
|------|-------------|
| `start_audio_stream` | Stream device audio to the host's speakers via ffplay. Restarts the scrcpy session if it was started without audio. |
| `stop_audio_stream` | Stop streaming audio to the host. |
| `audio_record_start` | Start recording device audio to `.wav` (default) or `.opus` on the host. Restarts the scrcpy session if needed. Stops automatically after `maxDuration` seconds (default 300). |
| `audio_record_stop` | Stop the recording and finalise the host-side file. |
| `audio_capture` | Capture a bounded clip of device audio and return it as an audio content block. Restarts the scrcpy session if needed. `durationSeconds` defaults to 5 (integer, max 30; a 5s default becomes 2.5s when ffmpeg has no libopus and the WAV fallback is used). `audioSource`/`audioDup` default to the running audio session's settings, so a clip can be taken during a recording or stream without interrupting it. |

For `audio_record_start`, the parent folder of `localPath` must already exist and be writable, and the returned path is absolute. `format`, not the filename extension, decides the content: `wav` is always RIFF/WAV and `opus` is always Ogg Opus, even when the name ends in `.wav`, `.webm` or `.mka`.

### Device Management


| Tool | Description |
|------|-------------|
| `device_list` | List all connected devices with serial, state, and model |
| `device_info` | Get model, Android version, screen size, SDK level, battery |
| `screen_on` | Wake the device screen |
| `screen_off` | Turn the screen off |
| `rotate_device` | Rotate the screen (requires active session). With video it returns once the screen has turned, or after 3 s saying it did not; without video it returns at once |
| `expand_notifications` | Pull down the notification panel (requires active session) |
| `expand_settings` | Pull down the quick settings panel (requires active session) |
| `collapse_panels` | Collapse notification/settings panels (requires active session) |
| `connect_wifi` | Enable WiFi ADB and connect to the device wirelessly. Returns the connection address. |
| `disconnect_wifi` | Disconnect from a wireless ADB device |

### Vision

| Tool | Description |
|------|-------------|
| `screenshot` | Capture the screen and return it as an image. ~33ms with scrcpy, ~500ms via ADB. With a session, right after an input it waits for the screen to settle (at most 2 s over USB, 3 s over Wi-Fi) |
| `screen_record_start` | Start recording the screen to a file on the device |
| `screen_record_stop` | Stop recording and optionally pull the file to the host; the pull may take up to 10 minutes |

### Input Control

All input tools use scrcpy (~5-10ms) when a session is active, otherwise fall back to ADB (~100-300ms).

| Tool | Description |
|------|-------------|
| `tap` | Tap at screen coordinates |
| `swipe` | Swipe from one point to another |
| `long_press` | Long press at coordinates; without `duration`, holds for the device's long-press time plus 100 ms. An explicit duration at or below the device's long-press time can act as a tap |
| `drag_drop` | Drag from one point to another after holding for the device's long-press time; `duration` is the movement time, with the hold added. Without a session the move takes longer, and Android 7.1 and older swipe without holding |
| `input_text` | Type a text string into the focused field. With a session on Android 7 or later, text over 100 UTF-8 bytes or containing non-ASCII characters other than supported accented letters is pasted, which replaces the device clipboard |
| `key_event` | Send a key event: HOME, BACK, ENTER, VOLUME_UP, VOLUME_DOWN, POWER, etc. |
| `scroll` | Scroll at a position (dx=horizontal, dy=vertical) |

### App Management

| Tool | Description |
|------|-------------|
| `app_start` | Launch an app by package name. An app already running comes back as it was left; prefix with `+` to force-stop it and start it in a fresh task. |
| `app_stop` | Force-stop an app |
| `app_install` | Install an APK from the host machine; may take up to 10 minutes |
| `app_uninstall` | Uninstall an app |
| `app_list` | List installed packages, optionally filter by name or system/third-party |
| `app_current` | Get the current foreground app and activity |

### UI Automation

| Tool | Description |
|------|-------------|
| `ui_dump` | Dump the UI hierarchy: one line per element by default (about a fifth the size of the XML), or uiautomator's raw XML with `format: "xml"` |
| `ui_find_element` | Find elements by text, resource ID, class name, or content description. Returns tap coordinates. |

### Shell & Files

| Tool | Description |
|------|-------------|
| `shell_exec` | Execute an arbitrary ADB shell command and return the output. `timeout` sets its limit in seconds (default 30, at most 600; your MCP client's own limit on tool calls also applies). A command that reaches it returns its output so far, marked as timed out, and may go on running on the device |
| `file_push` | Push a file from the host machine to the device; may take up to 10 minutes |
| `file_pull` | Pull a file from the device to the host machine; may take up to 10 minutes |
| `file_list` | List directory contents on the device. If some entries cannot be read, returns the others with a warning |

### Clipboard

| Tool | Description |
|------|-------------|
| `clipboard_get` | Get clipboard content. Uses scrcpy to bypass Android 10+ restrictions. |
| `clipboard_set` | Set clipboard content. Pass `paste: true` to also paste immediately. Stock Android 10+ requires an active session. |

## Skills

The server also serves an [Agent Skill](https://modelcontextprotocol.io/extensions/skills/overview) through the MCP skills extension (`io.modelcontextprotocol/skills`): `android-automation` explains how to drive a device reliably with these tools (native coordinates, finding elements, typing non-ASCII text, scrolling, sessions). Clients that support the extension offer it to the agent; others can still read it as the resource `skill://android-automation/SKILL.md`. Its source is in [`skills/`](skills/).

## Performance

| Operation | scrcpy (session active) | ADB fallback |
|-----------|------------------------|--------------|
| Screenshot | ~33ms | ~500ms |
| Tap / Swipe | ~5-10ms | ~100-300ms |
| Text input | ~5ms | ~100-300ms |
| Clipboard | ~10ms | unreliable on Android 10+ |

Start a session once at the beginning to unlock the fast path:

```
start_session → take screenshots → tap → swipe → ...
```

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `ADB_PATH` | `adb` | Path to the ADB binary |
| `ANDROID_SERIAL` | (none) | Default device serial, overrides auto-detection |
| `SCRCPY_SERVER_PATH` | (auto) | Path to the scrcpy-server binary |
| `SCRCPY_SERVER_VERSION` | (auto) | Version of the scrcpy-server binary |
| `SCRCPY_MCP_LAUNCHER` | (on) | Set to `0` to start the scrcpy server directly instead of through scrcpy-mcp's launcher (see [Troubleshooting](#troubleshooting)) |
| `FFMPEG_PATH` | `ffmpeg` | Path to the ffmpeg binary |
| `FFPLAY_PATH` | `ffplay` | Path to the ffplay binary (video stream viewer and audio playback) |

When only one device is connected, tools auto-detect it. With multiple devices, pass the `serial` parameter explicitly or set `ANDROID_SERIAL`.

## Troubleshooting

**`adb devices` shows `unauthorized`**
Accept the RSA fingerprint prompt on the device. If the prompt doesn't appear, revoke USB debugging authorizations in Developer Options and reconnect.

**`start_session` fails**
Make sure scrcpy is installed and the `scrcpy-server` binary is accessible. On Windows, add the folder containing both `scrcpy.exe` and `scrcpy-server` to your PATH, or set `SCRCPY_SERVER_PATH` to the full path of the `scrcpy-server` file.
* **File vs Directory**: Ensure `SCRCPY_SERVER_PATH` points directly to the `scrcpy-server` **file** itself (e.g. `C:\path\to\scrcpy-server`), NOT to its parent folder.
* **Android Directory Conflict**: If you previously pushed a directory to the server path, `/data/local/tmp/scrcpy-server.jar` on the Android device might have been created as a folder. Run `adb shell rm -rf /data/local/tmp/scrcpy-server.jar` to delete it.
* **Version Mismatch**: The client must send the exact version of the `scrcpy-server` file it pushes. To guarantee that, the server and the version are never resolved separately — one scrcpy install is resolved as a pair, and the version comes from the client belonging to that same install. The install is found in this order: `SCRCPY_SERVER_PATH` if set (its client is then located beside the server, or one prefix step away at `../../bin/scrcpy`); otherwise the `scrcpy` on your PATH, whose server is located beside it or at `../share/scrcpy/scrcpy-server`; otherwise whatever your package manager reports (`dpkg`, `pacman`, `rpm`, `apk`, `brew`). A symlinked client is resolved to its real directory before its counterpart is derived, so a link farm such as Homebrew's `bin/scrcpy` pairs with the install it points at rather than with the link's own directory. `SCRCPY_SERVER_VERSION` overrides the detected version if set. So on Windows, or when a GUI app launches the MCP without your shell PATH, pointing `SCRCPY_SERVER_PATH` at a server inside a complete scrcpy install is enough on its own, and it wins even if a different scrcpy comes first on your PATH — note that reading the version **runs that install's executable**, so point `SCRCPY_SERVER_PATH` only at an install you trust (the same trust the server file itself already requires, since it gets pushed to your device and executed there). If no client can be found for the resolved server (for example a lone `scrcpy-server` downloaded from the releases page), the client falls back to the default version and the server may exit with a version-mismatch error; set `SCRCPY_SERVER_VERSION` to your installed version (e.g., `"4.1"`). Run the `version` tool to see which version is in use and where it was resolved from. See the Environment Variables table above.

**`start_session` fails on a Samsung device with `stack corruption detected`**
Some Samsung firmwares abort the scrcpy server when its command line is long ([Genymobile/scrcpy#7169](https://github.com/Genymobile/scrcpy/issues/7169)); the limit differs between models, around 140 bytes on a Galaxy A04e. scrcpy-mcp avoids it by starting the server through a small launcher that passes the server options in an environment variable, so the command line stays short whatever the options are. The launcher is used on every device, and if it cannot be pushed or does not start the server, scrcpy-mcp logs why and starts the server directly. Seeing this error means the server was started directly: check that `SCRCPY_MCP_LAUNCHER` is not set to `0`, and the MCP server's log for why the launcher was not used.

**Screenshots are slow (~500ms)**
Start a scrcpy session with `start_session` to enable the fast video stream path. Requires scrcpy and ffmpeg.

**`start_video_stream` says the session has no video**
The device did not provide an H.264 stream, for example because it has no usable encoder. Use `screenshot`, which can still capture through `adb screencap`. If the error instead says the ffmpeg decoder is not running, call `stop_session` and then `start_video_stream` again to use a fresh session.

**`expand_notifications` / `expand_settings` / `collapse_panels` fail**
These tools require an active scrcpy session. Run `start_session` first.

**The device screen keeps turning off during long automations**
Start the session with `stayAwake: true` (plugged in only) or `screenOffTimeout: <seconds>`, which also works on battery. Both are restored when the session ends.

**`start_audio_stream` says ffplay was not found**
Install ffmpeg (ffplay ships with it), or set `FFPLAY_PATH` to the binary. The same applies to `audio_record_start` and `FFMPEG_PATH`.

**Audio plays on the device but not on the host**
With `audioSource: "playback"`, only audio that apps play as media is captured, and an app can opt out of capture altogether; Android does not hand that audio over. Use the default `output` source, which captures the whole output but mutes the device while it runs.

**`start_audio_stream` fails with "ffplay exited right after starting"**
The host's ffplay quit before playing anything; the error includes what ffplay printed. If it is `Option not found`, update scrcpy-mcp: releases up to 0.5.0 pass a channel option that ffplay from FFmpeg 7 on (Ubuntu 26.04 ships 8) no longer accepts. Otherwise check that ffplay can open the host's audio output.

**Audio recording is silent**
`REMOTE_SUBMIX` only captures what apps are actually playing — a recording made while nothing plays is digital silence, which is expected. Also check the device is not muted, and remember the default `output` source moves the audio to the host, so the device goes quiet while capturing. Use `audioSource: "playback"` with `audioDup: true` (Android 13+) to keep it audible.

**Audio tools report audio as unavailable**
Audio capture needs Android 11+ (SDK 30). On older devices the session still works for video, input, and clipboard.

**Clipboard doesn't work on Android 10+**
Stock Android 10 and later has no ADB clipboard shell command, so `clipboard_set` needs an active session; without one it returns an error and sets nothing. `clipboard_get` is restricted too: only the foreground app or the default keyboard may read the clipboard, so without a session it usually returns an error. Run `start_session` and try again — the scrcpy clipboard protocol bypasses these restrictions on most devices.

**Multiple devices connected**
Pass `serial` to each tool or set the `ANDROID_SERIAL` environment variable.

## Security

This server provides full control over connected Android devices. The `shell_exec` tool can run arbitrary commands, and `file_push`/`file_pull` can read and write any file accessible to the shell user.

- The server runs locally over stdio — it is not exposed to the network
- ADB requires USB debugging to be explicitly enabled on the device
- The device must accept your host's RSA key on first connection
- Only connect devices you own and trust the AI agent you are using

## License

MIT — see [LICENSE](LICENSE)
