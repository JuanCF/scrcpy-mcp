import { readdirSync, readFileSync } from "fs"
import { join } from "path"
import { fileURLToPath } from "url"
import { describe, it, expect } from "vitest"
import type { McpServer } from "@modelcontextprotocol/server"
import { loadSkills } from "@modelcontextprotocol/server/ext/skills/node"
import { registerSessionTools } from "../src/tools/session.js"
import { registerDeviceTools } from "../src/tools/device.js"
import { registerVisionTools } from "../src/tools/vision.js"
import { registerInputTools } from "../src/tools/input.js"
import { registerAppTools } from "../src/tools/apps.js"
import { registerClipboardTools } from "../src/tools/clipboard.js"
import { registerUiTools } from "../src/tools/ui.js"
import { registerShellTools } from "../src/tools/shell.js"
import { registerFileTools } from "../src/tools/files.js"
import { registerVideoTools } from "../src/tools/video.js"
import { registerAudioTools } from "../src/tools/audio.js"

const SKILLS_DIR = fileURLToPath(new URL("../skills", import.meta.url))

function registeredToolNames(): Set<string> {
  const names = new Set<string>()
  const server = { registerTool: (name: string) => names.add(name) } as unknown as McpServer
  for (const register of [
    registerSessionTools, registerDeviceTools, registerVisionTools, registerInputTools,
    registerAppTools, registerClipboardTools, registerUiTools, registerShellTools,
    registerFileTools, registerVideoTools, registerAudioTools,
  ]) {
    register(server)
  }
  return names
}

function markdownFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".md"))
    .map((f) => join(dir, f))
}

describe("bundled skills", () => {
  it("load without warnings", async () => {
    const warnings: unknown[] = []
    const catalog = await loadSkills(SKILLS_DIR, { strict: true, onWarning: (w) => warnings.push(w) })
    expect(warnings).toEqual([])
    expect(catalog.entries.map((s) => s.frontmatter.name)).toEqual(["android-automation"])
  })

  it("only name tools the server registers", () => {
    const tools = registeredToolNames()
    expect(tools.size).toBe(44)
    const named = new Set<string>()
    for (const file of markdownFiles(SKILLS_DIR)) {
      const text = readFileSync(file, "utf8")
      for (const m of text.matchAll(/\b([a-z][a-z_]*)\(\{/g)) named.add(m[1])
      for (const m of text.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)) named.add(m[1])
    }
    expect(named.size).toBeGreaterThan(10)
    expect([...named].filter((n) => !tools.has(n))).toEqual([])
  })
})
