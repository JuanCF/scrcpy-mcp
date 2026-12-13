#!/usr/bin/env node

import { createRequire } from "module"
import { fileURLToPath } from "url"
import { McpServer } from "@modelcontextprotocol/server"
import type { SkillCatalog } from "@modelcontextprotocol/server/ext/skills"
import { loadSkills } from "@modelcontextprotocol/server/ext/skills/node"
import { serveStdio } from "@modelcontextprotocol/server/stdio"
import { registerSessionTools } from "./tools/session.js"
import { registerDeviceTools } from "./tools/device.js"
import { registerVisionTools } from "./tools/vision.js"
import { registerInputTools } from "./tools/input.js"
import { registerAppTools } from "./tools/apps.js"
import { registerClipboardTools } from "./tools/clipboard.js"
import { registerUiTools } from "./tools/ui.js"
import { registerShellTools } from "./tools/shell.js"
import { registerFileTools } from "./tools/files.js"
import { registerVideoTools } from "./tools/video.js"
import { registerAudioTools } from "./tools/audio.js"
import { installShutdownHandlers } from "./utils/shutdown.js"
import { dialectFreeSchema } from "./utils/schema.js"

const { version } = createRequire(import.meta.url)("../package.json") as { version: string }

const SKILLS_DIR = fileURLToPath(new URL("../skills", import.meta.url))

async function loadBundledSkills(): Promise<SkillCatalog | null> {
  try {
    return await loadSkills(SKILLS_DIR)
  } catch (err) {
    console.error("[scrcpy-mcp] Skills not served, loading them failed:", err)
    return null
  }
}

type ToolRegistrar = (name: string, config: Record<string, unknown>, callback: unknown) => unknown

/** Registers every tool's schemas without the "$schema" key (see dialectFreeSchema). */
function leaveOutSchemaDialects(server: McpServer): void {
  const register = server.registerTool.bind(server) as unknown as ToolRegistrar
  const registerTool: ToolRegistrar = (name, config, callback) => register(name, {
    ...config,
    inputSchema: dialectFreeSchema(config.inputSchema),
    outputSchema: dialectFreeSchema(config.outputSchema),
  }, callback)
  server.registerTool = registerTool as unknown as typeof server.registerTool
}

function createServer(skills: SkillCatalog | null) {
  const server = new McpServer({
    name: "scrcpy-mcp",
    version,
  })
  leaveOutSchemaDialects(server)

  registerSessionTools(server)
  registerDeviceTools(server)
  registerVisionTools(server)
  registerInputTools(server)
  registerAppTools(server)
  registerClipboardTools(server)
  registerUiTools(server)
  registerShellTools(server)
  registerFileTools(server)
  registerVideoTools(server)
  registerAudioTools(server)
  skills?.attach(server)

  return server
}

try {
  const skills = await loadBundledSkills()
  serveStdio(() => createServer(skills), {
    onerror: (err) => console.error("[scrcpy-mcp] Transport error:", err),
  })
  installShutdownHandlers()
  console.error("[scrcpy-mcp] Server running on stdio")
} catch (err) {
  console.error("[scrcpy-mcp] Fatal error:", err)
  process.exit(1)
}
