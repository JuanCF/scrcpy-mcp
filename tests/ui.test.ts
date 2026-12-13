import { describe, it, expect } from "vitest"
import { compactUiDump, findResult, matchesClassName, parseUiNodes } from "../src/tools/ui.js"

const SAMPLE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.example.app" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[0,0][1080,2400]">
    <node index="0" text="Login" resource-id="com.example.app:id/btn_login" class="android.widget.Button" package="com.example.app" content-desc="Login button" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[360,1140][720,1260]" />
    <node index="1" text="Username" resource-id="com.example.app:id/input_user" class="android.widget.EditText" package="com.example.app" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" focused="true" scrollable="false" long-clickable="true" password="false" selected="false" bounds="[60,800][1020,900]" />
    <node index="2" text="" resource-id="" class="android.widget.ImageView" package="com.example.app" content-desc="Company logo" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[440,200][640,400]" />
  </node>
</hierarchy>`

describe("parseUiNodes", () => {
  it("parses all nodes from the hierarchy", () => {
    const nodes = parseUiNodes(SAMPLE_XML)
    expect(nodes.length).toBe(4) // root + 3 children
  })

  it("extracts text attribute", () => {
    const nodes = parseUiNodes(SAMPLE_XML)
    expect(nodes.find((n) => n.text === "Login")).toBeDefined()
    expect(nodes.find((n) => n.text === "Username")).toBeDefined()
  })

  it("extracts resource-id into resourceId field", () => {
    const nodes = parseUiNodes(SAMPLE_XML)
    const btn = nodes.find((n) => n.text === "Login")
    expect(btn?.resourceId).toBe("com.example.app:id/btn_login")
  })

  it("extracts class into className field", () => {
    const nodes = parseUiNodes(SAMPLE_XML)
    const btn = nodes.find((n) => n.text === "Login")
    expect(btn?.className).toBe("android.widget.Button")
  })

  it("extracts content-desc into contentDesc field", () => {
    const nodes = parseUiNodes(SAMPLE_XML)
    const logo = nodes.find((n) => n.contentDesc === "Company logo")
    expect(logo).toBeDefined()
  })

  it("computes tap coordinates as center of bounds", () => {
    const nodes = parseUiNodes(SAMPLE_XML)
    // bounds="[360,1140][720,1260]" → tapX=540, tapY=1200
    const btn = nodes.find((n) => n.text === "Login")
    expect(btn?.tapX).toBe(540)
    expect(btn?.tapY).toBe(1200)
  })

  it("computes tap coordinates correctly for a non-square bounds", () => {
    const nodes = parseUiNodes(SAMPLE_XML)
    // bounds="[60,800][1020,900]" → tapX=540, tapY=850
    const input = nodes.find((n) => n.text === "Username")
    expect(input?.tapX).toBe(540)
    expect(input?.tapY).toBe(850)
  })

  it("extracts clickable attribute", () => {
    const nodes = parseUiNodes(SAMPLE_XML)
    const btn = nodes.find((n) => n.text === "Login")
    const logo = nodes.find((n) => n.contentDesc === "Company logo")
    expect(btn?.clickable).toBe(true)
    expect(logo?.clickable).toBe(false)
  })

  it("returns empty array for empty or invalid XML", () => {
    expect(parseUiNodes("")).toHaveLength(0)
    expect(parseUiNodes("not xml at all")).toHaveLength(0)
  })

  it("skips nodes without valid bounds", () => {
    const xml = `<hierarchy><node text="bad" bounds="invalid" class="X" resource-id="" content-desc="" clickable="false" /></hierarchy>`
    expect(parseUiNodes(xml)).toHaveLength(0)
  })
})

describe("parseUiNodes attribute values", () => {
  const node = (attrs: string) =>
    `<hierarchy rotation="0"><node index="0" ${attrs} bounds="[98,111][574,166]" /></hierarchy>`

  // Captured from a Galaxy A04e: uiautomator switches to single quotes when a
  // value holds a double quote, and escapes &, <, > and ' as entities.
  it("reads a single-quoted value and decodes its entities", () => {
    const [el] = parseUiNodes(node(
      "text='a(b)c!d?e&amp;f*g;h|i&lt;j&gt;k[l]m{n}o$p`q\"r&apos;sTu\\v' " +
      'resource-id="com.android.settings.intelligence:id/search_src_text" ' +
      'class="android.widget.AutoCompleteTextView"'
    ))
    expect(el.text).toBe("a(b)c!d?e&f*g;h|i<j>k[l]m{n}o$p`q\"r'sTu\\v")
    expect(el.resourceId).toBe("com.android.settings.intelligence:id/search_src_text")
    expect(el.className).toBe("android.widget.AutoCompleteTextView")
  })

  it("decodes numeric character references, emoji included", () => {
    const [el] = parseUiNodes(node('text="hola &#128075; ok" content-desc="caf&#xE9;"'))
    expect(el.text).toBe("hola 👋 ok")
    expect(el.contentDesc).toBe("café")
  })

  it("does not take an attribute name from inside another attribute's value", () => {
    const [el] = parseUiNodes(node(`content-desc='say text="hi"' text="real"`))
    expect(el.contentDesc).toBe('say text="hi"')
    expect(el.text).toBe("real")
  })

  it("leaves unknown entity references as they are", () => {
    const [el] = parseUiNodes(node('text="a &nbsp; b"'))
    expect(el.text).toBe("a &nbsp; b")
  })
})

describe("ui_find_element filtering logic", () => {
  const nodes = parseUiNodes(SAMPLE_XML)

  it("filters by text (partial, case-insensitive)", () => {
    const results = nodes.filter((el) => el.text.toLowerCase().includes("login"))
    expect(results).toHaveLength(1)
    expect(results[0].text).toBe("Login")
  })

  it("filters by resourceId (exact match)", () => {
    const results = nodes.filter((el) => el.resourceId === "com.example.app:id/btn_login")
    expect(results).toHaveLength(1)
  })

  it("filters by className (exact match)", () => {
    const results = nodes.filter((el) => el.className === "android.widget.Button")
    expect(results).toHaveLength(1)
  })

  it("filters by contentDesc (partial, case-insensitive)", () => {
    const results = nodes.filter((el) => el.contentDesc.toLowerCase().includes("logo"))
    expect(results).toHaveLength(1)
    expect(results[0].contentDesc).toBe("Company logo")
  })

  it("returns no results when criteria match nothing", () => {
    const results = nodes.filter((el) => el.text.toLowerCase().includes("nonexistent"))
    expect(results).toHaveLength(0)
  })

  it("applies multiple criteria as AND", () => {
    // Button with text "Login" AND class "android.widget.Button"
    const results = nodes
      .filter((el) => el.text.toLowerCase().includes("login"))
      .filter((el) => el.className === "android.widget.Button")
    expect(results).toHaveLength(1)

    // EditText with text "Login" — no match (Login is a Button, not EditText)
    const noMatch = nodes
      .filter((el) => el.text.toLowerCase().includes("login"))
      .filter((el) => el.className === "android.widget.EditText")
    expect(noMatch).toHaveLength(0)
  })
})

describe("compactUiDump", () => {
  it("writes one line per element, leaving out layout-only containers", () => {
    expect(compactUiDump(SAMPLE_XML).split("\n")).toEqual([
      "rotation=0",
      'Button "Login" desc="Login button" id=com.example.app:id/btn_login [360,1140][720,1260] clickable pkg=com.example.app',
      'EditText "Username" id=com.example.app:id/input_user [60,800][1020,900] clickable long-clickable focused pkg=com.example.app',
      'ImageView desc="Company logo" [440,200][640,400] pkg=com.example.app',
    ])
  })

  it("indents children under the element that contains them", () => {
    const xml = `<hierarchy rotation="1">
      <node class="android.widget.FrameLayout" package="com.android.settings" bounds="[0,0][1600,720]">
        <node class="androidx.recyclerview.widget.RecyclerView" resource-id="com.android.settings:id/recycler_view" package="com.android.settings" scrollable="true" bounds="[0,100][1600,720]">
          <node class="android.widget.LinearLayout" package="com.android.settings" clickable="true" bounds="[0,100][1600,230]">
            <node class="android.widget.TextView" text="Connections" resource-id="android:id/title" package="com.android.settings" bounds="[121,126][303,170]" />
          </node>
        </node>
      </node>
    </hierarchy>`
    expect(compactUiDump(xml).split("\n")).toEqual([
      "rotation=1",
      "RecyclerView id=com.android.settings:id/recycler_view [0,100][1600,720] scrollable pkg=com.android.settings",
      "  LinearLayout [0,100][1600,230] clickable",
      '    TextView "Connections" id=android:id/title [121,126][303,170]',
    ])
  })

  it("decodes entities, quotes text as JSON, and shows checked, disabled and hint", () => {
    const xml = `<hierarchy rotation="0">
      <node class="android.widget.EditText" text='say "hi" it&apos;s' hint="Search" package="p.q" focused="true" bounds="[0,0][10,10]" />
      <node class="android.widget.Switch" text="" package="p.q" checkable="true" checked="true" enabled="false" bounds="[0,10][10,20]" />
    </hierarchy>`
    expect(compactUiDump(xml).split("\n")).toEqual([
      "rotation=0",
      'EditText "say \\"hi\\" it\'s" hint="Search" [0,0][10,10] focused pkg=p.q',
      "Switch [0,10][10,20] checkable checked disabled pkg=p.q",
    ])
  })

  it("names the package again only where it changes", () => {
    const xml = `<hierarchy rotation="0">
      <node class="android.widget.FrameLayout" resource-id="a:id/root" package="com.app" bounds="[0,0][9,9]">
        <node class="android.widget.Button" text="OK" package="com.app" bounds="[0,0][9,9]" />
        <node class="android.widget.TextView" text="Shade" package="com.android.systemui" bounds="[0,0][9,9]" />
      </node>
    </hierarchy>`
    expect(compactUiDump(xml).split("\n")).toEqual([
      "rotation=0",
      "FrameLayout id=a:id/root [0,0][9,9] pkg=com.app",
      '  Button "OK" [0,0][9,9]',
      '  TextView "Shade" [0,0][9,9] pkg=com.android.systemui',
    ])
  })

  it("is much smaller than the XML it comes from", () => {
    expect(compactUiDump(SAMPLE_XML).length).toBeLessThan(SAMPLE_XML.length / 3)
  })
})

describe("matchesClassName", () => {
  it("accepts the fully qualified name or the simple name the compact dump shows", () => {
    expect(matchesClassName("android.widget.Button", "android.widget.Button")).toBe(true)
    expect(matchesClassName("android.widget.Button", "Button")).toBe(true)
    expect(matchesClassName("android.widget.ImageButton", "Button")).toBe(false)
    expect(matchesClassName("android.widget.Button", "widget.Button")).toBe(false)
  })
})

describe("findResult", () => {
  const nodes = parseUiNodes(SAMPLE_XML)

  it("leaves out empty resourceId and contentDesc but keeps text, even empty", () => {
    const { elements } = findResult(nodes, 30)
    expect(elements[0]).toEqual({
      text: "", className: "android.widget.FrameLayout", bounds: "[0,0][1080,2400]",
      tapX: 540, tapY: 1200, clickable: false,
    })
    expect(elements[1]).toMatchObject({ resourceId: "com.example.app:id/btn_login", contentDesc: "Login button" })
    expect(elements[3]).not.toHaveProperty("resourceId")
  })

  it("counts every match but lists at most maxResults", () => {
    expect(findResult(nodes, 2)).toMatchObject({ count: 4, truncated: true })
    expect(findResult(nodes, 2).elements).toHaveLength(2)
    expect(findResult(nodes, 30)).not.toHaveProperty("truncated")
  })
})
