import { McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"
import { execAdbShell, resolveSerial } from "../utils/adb.js"

interface UiElement {
  text: string
  resourceId: string
  className: string
  contentDesc: string
  bounds: string
  tapX: number
  tapY: number
  clickable: boolean
}

const XML_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'",
}

/** Replace XML character and entity references with the characters they stand for. */
function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (ref, body: string) => {
    if (body[0] !== "#") return XML_ENTITIES[body] ?? ref
    const code = body[1] === "x" || body[1] === "X"
      ? parseInt(body.slice(2), 16)
      : parseInt(body.slice(1), 10)
    return code <= 0x10ffff ? String.fromCodePoint(code) : ref
  })
}

/**
 * A node's attributes, decoded. uiautomator wraps a value in single quotes
 * when it contains a double quote, so both delimiters occur; scanning the
 * attributes in order also keeps a name that appears inside another
 * attribute's value from matching.
 */
function parseAttributes(attrs: string): Map<string, string> {
  const result = new Map<string, string>()
  for (const m of attrs.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    result.set(m[1], decodeXmlEntities(m[2] ?? m[3]))
  }
  return result
}

export function parseUiNodes(xml: string): UiElement[] {
  const elements: UiElement[] = []
  const nodeRegex = /<node\s([^>]+?)(?:\/>|>)/gs
  let match: RegExpExecArray | null

  while ((match = nodeRegex.exec(xml)) !== null) {
    const attributes = parseAttributes(match[1])
    const attr = (name: string): string => attributes.get(name) ?? ""

    const bounds = attr("bounds")
    const boundsMatch = bounds.match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/)
    if (!boundsMatch) continue

    const x1 = parseInt(boundsMatch[1], 10)
    const y1 = parseInt(boundsMatch[2], 10)
    const x2 = parseInt(boundsMatch[3], 10)
    const y2 = parseInt(boundsMatch[4], 10)

    elements.push({
      text: attr("text"),
      resourceId: attr("resource-id"),
      className: attr("class"),
      contentDesc: attr("content-desc"),
      bounds,
      tapX: Math.round((x1 + x2) / 2),
      tapY: Math.round((y1 + y2) / 2),
      clickable: attr("clickable") === "true",
    })
  }

  return elements
}

export const DEFAULT_MAX_FIND_RESULTS = 30

/**
 * ui_find_element's answer: every match counted, at most maxResults listed,
 * and empty resourceId and contentDesc left out of each (text stays, even
 * when empty), since every field costs tokens on every match.
 */
export function findResult(matches: UiElement[], maxResults: number) {
  const elements = matches.slice(0, maxResults).map(({ resourceId, contentDesc, ...rest }) => ({
    text: rest.text,
    ...(resourceId ? { resourceId } : {}),
    className: rest.className,
    ...(contentDesc ? { contentDesc } : {}),
    bounds: rest.bounds,
    tapX: rest.tapX,
    tapY: rest.tapY,
    clickable: rest.clickable,
  }))
  return {
    count: matches.length,
    elements,
    ...(matches.length > elements.length ? { truncated: true } : {}),
  }
}

/**
 * Whether `className` names `actual`, fully qualified or by its simple name,
 * as the compact dump shows it.
 */
export function matchesClassName(actual: string, className: string): boolean {
  return actual === className || (!className.includes(".") && actual.split(".").at(-1) === className)
}

// Flags shown in the compact dump when they are true; the rest of uiautomator's
// attributes are shown only when they carry something (text, id, ...).
const COMPACT_FLAGS = [
  "clickable", "long-clickable", "scrollable", "checkable", "checked", "focused", "selected", "password",
]

/**
 * The hierarchy as one line per element, indented by nesting: the class's
 * simple name, "text", desc="...", hint="...", id=..., the bounds, the flags
 * that are true, "disabled", and pkg=... where the package changes. Elements
 * with none of these (layout-only containers) are left out and their children
 * move up a level. About a fifth the size of the XML, most of which is
 * attributes at their default value.
 */
export function compactUiDump(xml: string): string {
  const lines: string[] = []
  const rotation = xml.match(/<hierarchy\b[^>]*\brotation=["'](\d)["']/)
  if (rotation) lines.push(`rotation=${rotation[1]}`)

  // One entry per open <node>: whether it got a line, and the package the
  // lines so far say is in effect (a hidden node shows no package).
  const open: { shown: boolean; pkg: string }[] = []
  let depth = 0
  for (const m of xml.matchAll(/<node\s([^>]*?)(\/?)>|<\/node>/gs)) {
    if (m[1] === undefined) {
      if (open.pop()?.shown) depth--
      continue
    }
    const a = parseAttributes(m[1])
    const get = (name: string): string => a.get(name) ?? ""
    const flags = COMPACT_FLAGS.filter((flag) => get(flag) === "true")
    if (get("enabled") === "false") flags.push("disabled")
    const parentPkg = open.at(-1)?.pkg ?? ""
    const shown = Boolean(get("text") || get("content-desc") || get("resource-id") || flags.length)

    if (shown) {
      const parts = [get("class").split(".").at(-1) || "node"]
      if (get("text")) parts.push(JSON.stringify(get("text")))
      if (get("content-desc")) parts.push(`desc=${JSON.stringify(get("content-desc"))}`)
      if (get("hint") && get("hint") !== get("text")) parts.push(`hint=${JSON.stringify(get("hint"))}`)
      if (get("resource-id")) parts.push(`id=${get("resource-id")}`)
      if (get("bounds")) parts.push(get("bounds"))
      parts.push(...flags)
      if (get("package") && get("package") !== parentPkg) parts.push(`pkg=${get("package")}`)
      lines.push("  ".repeat(depth) + parts.join(" "))
    }
    if (m[2] !== "/") {
      open.push({ shown, pkg: shown ? get("package") || parentPkg : parentPkg })
      if (shown) depth++
    }
  }
  return lines.join("\n")
}

async function dumpUiXml(serial: string): Promise<string> {
  const tmpPath = `/sdcard/.ui_dump_${Date.now()}_${Math.random().toString(36).slice(2)}.xml`
  const raw = await execAdbShell(
    serial,
    `uiautomator dump --compressed ${tmpPath} 2>&1; cat ${tmpPath} 2>/dev/null; rm -f ${tmpPath}`
  )

  const hierarchyStart = raw.search(/<hierarchy\b/)
  const openingTag = hierarchyStart === -1
    ? undefined
    : raw.slice(hierarchyStart).match(/^<hierarchy\b[^>]*>/s)?.[0]
  if (hierarchyStart !== -1 && openingTag) {
    const declaration = raw.slice(0, hierarchyStart).match(/<\?xml[\s\S]*?\?>\s*$/)?.[0]
    const start = declaration ? hierarchyStart - declaration.length : hierarchyStart
    if (openingTag.endsWith("/>")) {
      return raw.slice(start, hierarchyStart + openingTag.length).trim()
    }
    const closingTag = "</hierarchy>"
    const end = raw.indexOf(closingTag, hierarchyStart + openingTag.length)
    if (end !== -1) return raw.slice(start, end + closingTag.length).trim()
  }

  const [beforeXml, ...partialXml] = raw.split(/<\?xml|<hierarchy\b/)
  const incomplete = partialXml.length > 0
  const output = beforeXml.replace(/UI hier[^\n]*dumped to:[^\n]*/gi, "").trim()
  const details = output || !incomplete ? `uiautomator output: ${output || "no output"}\n` : ""
  throw new Error(
    `Could not read the UI hierarchy${incomplete ? ": it was cut off before its end" : ""}.\n` +
    details +
    "The screen may be changing or another dump may be running; retry once the screen settles, " +
    "do not run two dumps at once, or use screenshot instead."
  )
}

export function registerUiTools(server: McpServer): void {
  server.registerTool(
    "ui_dump",
    {
      description: "Dump the UI hierarchy of the current screen, by default one line per element indented by nesting: class, \"text\", desc=, hint=, id=, bounds, and the flags that are true (clickable, scrollable, checked, focused, ...), leaving out layout-only containers. format='xml' returns uiautomator's raw XML, about five times larger. ui_find_element gives tap coordinates.",
      inputSchema: {
        format: z.enum(["compact", "xml"]).optional().default("compact").describe("compact (default): one line per element; xml: uiautomator's raw XML"),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: {
        format: z.enum(["compact", "xml"]),
        compact: z.string().optional().describe("The hierarchy, one line per element (format compact)"),
        xml: z.string().optional().describe("The hierarchy as a uiautomator XML document (format xml)"),
      },
      annotations: {
        title: "Dump UI Hierarchy",
        readOnlyHint: true,
        openWorldHint: true,
      },
    },
    async ({ format, serial }) => {
      try {
        const s = await resolveSerial(serial)
        const xml = await dumpUiXml(s)
        if (format === "xml") {
          return {
            content: [{ type: "text", text: xml }],
            structuredContent: { format, xml },
          }
        }
        const compact = compactUiDump(xml)
        return {
          content: [{ type: "text", text: compact }],
          structuredContent: { format, compact },
        }
      } catch (error) {
        const err = error as Error
        return {
          content: [{
            type: "text",
            text: JSON.stringify({ error: true, message: err.message }),
          }],
          isError: true as const,
        }
      }
    }
  )

  server.registerTool(
    "ui_find_element",
    {
      description: "Find UI elements on screen by text, resource ID, class name, or content description. Returns matching elements with their tap coordinates (empty resourceId and contentDesc are left out). At least one search criterion must be provided.",
      inputSchema: {
        text: z.string().optional().describe("Text content to search for (partial match, case-insensitive)"),
        resourceId: z.string().optional().describe("Resource ID to match exactly (e.g., 'com.app:id/button')"),
        className: z.string().optional().describe("Class name to match exactly, fully qualified ('android.widget.Button') or simple ('Button', as ui_dump shows it)"),
        contentDesc: z.string().optional().describe("Content description to search for (partial match, case-insensitive)"),
        maxResults: z.number().int().positive().optional().default(DEFAULT_MAX_FIND_RESULTS).describe("List at most this many matches (default 30); count still reports them all"),
        serial: z.string().optional().describe("Device serial number"),
      },
      outputSchema: {
        count: z.number().int().describe("Number of matching elements"),
        truncated: z.boolean().optional().describe("Present when more elements matched than maxResults lists"),
        elements: z.array(
          z.object({
            text: z.string().describe("Visible text of the element"),
            resourceId: z.string().optional().describe("Resource ID of the element, when it has one"),
            className: z.string().describe("Widget class name"),
            contentDesc: z.string().optional().describe("Content description (accessibility label), when it has one"),
            bounds: z.string().describe("Raw bounds string [x1,y1][x2,y2]"),
            tapX: z.number().int().describe("X coordinate of the element center"),
            tapY: z.number().int().describe("Y coordinate of the element center"),
            clickable: z.boolean().describe("Whether the element is clickable"),
          })
        ).describe("Matching UI elements with tap coordinates"),
      },
      annotations: {
        title: "Find UI Element",
        readOnlyHint: true,
        openWorldHint: true,
      },
    },
    async ({ text, resourceId, className, contentDesc, maxResults, serial }) => {
      try {
        if (!text && !resourceId && !className && !contentDesc) {
          return {
            content: [{
              type: "text",
              text: JSON.stringify({ error: true, message: "At least one search criterion must be provided" }),
            }],
            isError: true as const,
          }
        }

        const s = await resolveSerial(serial)
        const xml = await dumpUiXml(s)
        let results = parseUiNodes(xml)

        if (text) {
          const lower = text.toLowerCase()
          results = results.filter((el) => el.text.toLowerCase().includes(lower))
        }
        if (resourceId) {
          results = results.filter((el) => el.resourceId === resourceId)
        }
        if (className) {
          results = results.filter((el) => matchesClassName(el.className, className))
        }
        if (contentDesc) {
          const lower = contentDesc.toLowerCase()
          results = results.filter((el) => el.contentDesc.toLowerCase().includes(lower))
        }

        const structured = findResult(results, maxResults)
        return {
          content: [{ type: "text", text: JSON.stringify(structured) }],
          structuredContent: structured,
        }
      } catch (error) {
        const err = error as Error
        return {
          content: [{
            type: "text",
            text: JSON.stringify({ error: true, message: err.message }),
          }],
          isError: true as const,
        }
      }
    }
  )
}
