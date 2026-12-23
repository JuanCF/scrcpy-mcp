# AGENTS.md

Guidelines for AI coding agents working on scrcpy-mcp.

## Project Overview

scrcpy-mcp is a Model Context Protocol (MCP) server that provides AI agents with vision and control over Android devices via ADB and scrcpy. It exposes tools for device management, input, screenshots, and more.

## Project Documentation

- **[docs/ROADMAP.md](docs/ROADMAP.md)** - Implementation roadmap with phases and milestones
- **[docs/PLAN.md](docs/PLAN.md)** - Detailed implementation plan with architecture and tool specifications
- **[docs/AUDIO_PLAN.md](docs/AUDIO_PLAN.md)** - Audio streaming design (phases, protocol facts, task checklist)
- **[docs/CONTRIBUTING.md](docs/CONTRIBUTING.md)** - Contributor workflow

## Build/Lint/Test Commands

```bash
# Build the project
npm run build

# Development mode (run directly with tsx)
npm run dev

# Run the built server
npm start

# Run MCP Inspector for testing
npm run inspect

# Lint check
npm run lint

# Lint with auto-fix
npm run lint:fix

# Type check
npx tsc --noEmit

# Run all tests
npm run test

# Run integration tests only
npm run test:integration

# Run a single test file
npx vitest run tests/example.test.ts

# Run tests matching a pattern
npx vitest run --testNamePattern "device"
```

## Project Structure

```text
src/
├── index.ts           # Entry point, server setup, tool registration
├── utils/
│   ├── adb.ts         # ADB utility functions (exec, device detection, etc.)
│   ├── audio.ts       # Audio hub, playback sink, recording/clip encoder sinks
│   ├── ffmpeg.ts      # ffmpeg/ffplay binary resolution
│   ├── file-names.ts  # Device serials as part of host file names
│   ├── h264.ts        # H.264 SPS parsing (frame size changes on rotation)
│   ├── launcher.ts    # Pushes the launcher that starts the scrcpy server
│   ├── launcher-jar.ts # Generated: the launcher jar, base64 (npm run build:launcher)
│   ├── scrcpy.ts      # scrcpy session lifecycle, control protocol, video decode
│   ├── mjpeg.ts       # HTTP MJPEG server and ffplay viewer launcher
│   ├── screen-record.ts # Screen recording state and device-side stop
│   ├── shutdown.ts    # Stops streams, viewers and sessions when the client goes away
│   └── constants.ts   # Shared constants (protocol types, env vars, keycodes)
└── tools/
    ├── apps.ts        # App management (start, stop, install, uninstall, list, current)
    ├── audio.ts       # Audio streaming, recording, and clip capture tools
    ├── clipboard.ts   # Clipboard get/set (scrcpy + ADB fallback)
    ├── device.ts      # Device management (list, info, screen, panels, rotation, WiFi)
    ├── files.ts       # File push/pull/list
    ├── input.ts       # Touch/keyboard/scroll input (scrcpy + ADB fallback)
    ├── session.ts     # scrcpy session start/stop
    ├── shell.ts       # Arbitrary ADB shell command execution
    ├── ui.ts          # UI hierarchy dump and element finder
    ├── video.ts       # MJPEG video stream start/stop
    └── vision.ts      # Screenshot and recording
skills/
└── android-automation/ # Agent Skill served over MCP (skills extension), shipped in the npm package
```

## Code Style Guidelines

### Imports

- Use ESM imports with `.js` extension for local modules (required by Node16 moduleResolution)
- Group imports: external packages first, then local modules
- Import from the v2 SDK packages: `McpServer` from `@modelcontextprotocol/server`, `serveStdio` from `@modelcontextprotocol/server/stdio`

```typescript
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { execAdbShell, resolveSerial } from "../utils/adb.js";
```

### Formatting

- No semicolons at end of statements
- 2-space indentation, max line length ~100 characters — for code. String literals, template literals, URLs and regexes are exempt (`max-len` in `eslint.config.js` sets `ignoreStrings`, `ignoreTemplateLiterals`, `ignoreUrls`, `ignoreRegExpLiterals`), so the long single-line tool `description` and `.describe()` strings are intentional; don't rewrap them. `npm run lint` is the authority.
- Trailing commas in multiline arrays/objects

### Types

- Use TypeScript strict mode
- Define interfaces for complex objects, `type` for unions/aliases
- Prefer `interface` for object shapes, `const` for constant objects

```typescript
interface DeviceInfo {
  serial: string;
  state: "device" | "unauthorized" | "offline" | string;
  model?: string;
}

type Keycode = string | number;
```

### Naming Conventions

- **Variables/functions:** camelCase (`execAdb`, `resolveSerial`)
- **Interfaces/types:** PascalCase (`DeviceInfo`, `ExecResult`)
- **Constants:** UPPER_SNAKE_CASE (`KEYCODE_MAP`, `DEFAULT_TIMEOUT`)
- **Files:** lowercase (`device.ts`, `adb.ts`)
- **Tool names:** snake_case (`device_list`, `screen_on`)

### Function Style

- Prefer `async/await` over raw promises
- Arrow functions for callbacks, named declarations for exported utilities
- Use early returns to reduce nesting

### Error Handling

- Throw `Error` objects with descriptive messages including context (command, device serial, etc.)
- Use `{ cause }` option to preserve error chain
- Return error info in tool responses rather than throwing for user-facing errors

```typescript
throw new Error(
  `ADB command failed: ${ADB_PATH} ${args.join(" ")}\n${err.stderr || err.message}`,
  { cause: error }
);
```

### MCP Tool Registration Pattern

```typescript
server.registerTool(
  "tool_name",
  {
    description: "Description of what the tool does",
    inputSchema: {
      param: z.string().optional().describe("Parameter description"),
      required: z.number().describe("Required parameter"),
    },
    outputSchema: {
      result: z.string().describe("Description of the result field"),
    },
    annotations: {
      title: "Human-Readable Tool Title",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  async ({ param, required }) => {
    const result = await doWork(param, required)
    return {
      content: [{ type: "text", text: JSON.stringify(result) }],
      structuredContent: result,
    }
  }
)
```

### Zod Schema Patterns

- Use `.optional()` for optional params, `.describe()` for documentation
- Use `.default()` for defaults, `.int().nonnegative()` for coordinates

```typescript
{
  x: z.number().int().nonnegative().describe("X coordinate"),
  serial: z.string().optional().describe("Device serial number"),
  duration: z.number().int().positive().optional().default(300),
}
```

### Environment Variables

- `ADB_PATH`: Custom ADB binary path (default: "adb")
- `ANDROID_SERIAL`: Default device serial
- `FFMPEG_PATH`: Custom ffmpeg binary path (default: "ffmpeg")
- `FFPLAY_PATH`: Custom ffplay binary path (default: "ffplay")
- `SCRCPY_MCP_LAUNCHER`: Set to `0` to start the scrcpy server directly instead of through the launcher

### Comments

- Avoid comments unless code is genuinely complex
- Use `console.error()` for server-side logging (stderr, not MCP protocol)

## Key Implementation Notes

### ADB Utilities (`src/utils/adb.ts`)

- `execAdb()`: Run adb command, returns `{ stdout, stderr }`
- `execAdbRaw()`: Run adb command, returns `Buffer` (binary data)
- `execAdbShell()`: Run `adb -s <serial> shell <command>`
- `resolveSerial()`: Auto-detect device or validate provided serial
- `getDevices()`: Parse `adb devices -l` output
- `getScreenSize()`: Parse `wm size` to get native display resolution

### Tool Response Format

```typescript
{
  content: [
    { type: "text", text: "..." } |
    { type: "image", data: base64, mimeType: "image/png" } |
    { type: "audio", data: base64, mimeType: "audio/ogg" }
  ],
  structuredContent?: { ... }  // mirror of the JSON text for programmatic consumers
  isError?: true               // set for error responses
}
```

### Skills (`skills/`)

- `src/index.ts` loads every skill folder under `skills/` with `loadSkills()` and attaches it to the server, so clients get it through `skills/list` and `resources/read` (`skill://<name>/...`)
- When you rename a tool or change how it behaves, update the skill too: `tests/skills.test.ts` fails if a skill names a tool the server does not register

### Server Launcher (`launcher/ScrcpyMcpLauncher.java`)

- The scrcpy server is started as `app_process / ScrcpyMcpLauncher`, with its options in the `SCRCPY_MCP_ARGS` environment variable, because some Samsung firmwares abort it when the command line is long (Genymobile/scrcpy#7169)
- `buildServerArgs()` builds either form (`"launcher"` or `"direct"`); `startSession()` falls back to `"direct"` if the launcher cannot be pushed or never starts the server
- The launcher jar is embedded in `src/utils/launcher-jar.ts`. After changing the Java source, run `npm run build:launcher` (needs a JDK and `ANDROID_HOME` with the build tools) and commit the regenerated module

## Before Committing

1. Run `npm run lint` and fix any issues
2. Run `npm run build` to ensure it compiles
3. Run `npm run test` to verify tests pass
4. Test with `npm run inspect` if making tool changes
