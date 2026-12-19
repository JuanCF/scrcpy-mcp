import { describe, it, expect } from "vitest"
import {
  amStartCommand,
  amStartError,
  isUninstallSuccess,
  isValidPackageName,
  launcherComponent,
} from "../src/tools/apps.js"

describe("isValidPackageName", () => {
  it("accepts standard dotted package names", () => {
    expect(isValidPackageName("com.example.app")).toBe(true)
    expect(isValidPackageName("org.test.package")).toBe(true)
    expect(isValidPackageName("com.google.android.gms")).toBe(true)
    expect(isValidPackageName("com.example.app2")).toBe(true)
    expect(isValidPackageName("com.example.my_app")).toBe(true)
  })

  it("rejects single-segment names (no dots)", () => {
    expect(isValidPackageName("foo")).toBe(false)
    expect(isValidPackageName("myapp")).toBe(false)
  })

  it("rejects names where a segment starts with a digit", () => {
    expect(isValidPackageName("com.1example.app")).toBe(false)
    expect(isValidPackageName("1abc.def.ghi")).toBe(false)
  })

  it("rejects empty segments (consecutive dots)", () => {
    expect(isValidPackageName("com..example")).toBe(false)
    expect(isValidPackageName(".com.example")).toBe(false)
    expect(isValidPackageName("com.example.")).toBe(false)
  })

  it("rejects empty string", () => {
    expect(isValidPackageName("")).toBe(false)
  })

  it("rejects names with shell-unsafe characters", () => {
    expect(isValidPackageName("com.example;rm -rf /")).toBe(false)
    expect(isValidPackageName("com.example app")).toBe(false)
    expect(isValidPackageName("com.example/app")).toBe(false)
    expect(isValidPackageName("com.example&app")).toBe(false)
  })
})

describe("app_uninstall success detection", () => {
  it("treats 'Success' output as success", () => {
    expect(isUninstallSuccess("Success")).toBe(true)
  })

  it("treats empty output as success (app may already be gone)", () => {
    expect(isUninstallSuccess("")).toBe(true)
  })

  it("treats 'Failure' prefix as failure", () => {
    expect(isUninstallSuccess("Failure")).toBe(false)
    expect(isUninstallSuccess("Failure [DELETE_FAILED_INTERNAL_ERROR]")).toBe(false)
  })

  it("treats DELETE_FAILED anywhere in output as failure", () => {
    expect(isUninstallSuccess("Exception occurred while executing:\nDELETE_FAILED_INTERNAL_ERROR")).toBe(false)
  })
})

describe("launcherComponent", () => {
  // As printed by query-activities on Android 14 (Galaxy A04e).
  it("returns the activity from a single match", () => {
    const output = "1 activities found:\n" +
      "  Activity #0:\n" +
      "    priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=true\n" +
      "    com.android.settings/.Settings\n"
    expect(launcherComponent(output)).toBe("com.android.settings/.Settings")
  })

  it("returns the first activity when there are several matches", () => {
    const output = "2 activities found:\n" +
      "  Activity #0:\n" +
      "    com.example.app/.FirstActivity\n" +
      "  Activity #1:\n" +
      "    com.example.app/.SecondActivity\n"
    expect(launcherComponent(output)).toBe("com.example.app/.FirstActivity")
  })

  it("accepts a fully qualified inner class name", () => {
    const output = "1 activities found:\n" +
      "  Activity #0:\n" +
      "    com.example.app/com.example.app.ui.Main$Alias\n"
    expect(launcherComponent(output)).toBe("com.example.app/com.example.app.ui.Main$Alias")
  })

  it("returns null when no activities are found", () => {
    expect(launcherComponent("No activities found\n")).toBeNull()
  })

  it("throws on output from a device without query-activities", () => {
    expect(() => launcherComponent("Unknown command: query-activities"))
      .toThrow("Unexpected query-activities output: Unknown command: query-activities")
  })
})

describe("amStartCommand", () => {
  it("launches like the home screen: NEW_TASK | RESET_TASK_IF_NEEDED", () => {
    expect(amStartCommand("com.android.settings/.Settings", false)).toBe(
      "am start -a android.intent.action.MAIN -c android.intent.category.LAUNCHER " +
        "-f 0x10200000 -n 'com.android.settings/.Settings'"
    )
  })

  it("uses the category where the activity was found", () => {
    expect(amStartCommand(
      "com.samsung.android.lool/.main.MainActivity",
      false,
      "android.intent.category.INFO"
    )).toContain("-c android.intent.category.INFO ")
  })

  it("clears the task for a fresh start: NEW_TASK | CLEAR_TASK", () => {
    expect(amStartCommand("com.android.settings/.Settings", true)).toContain("-f 0x10008000 ")
  })

  it("quotes the component so the shell keeps an inner class's $", () => {
    expect(amStartCommand("com.google.android.youtube/.app.honeycomb.Shell$HomeActivity", false))
      .toMatch(/ -n 'com\.google\.android\.youtube\/\.app\.honeycomb\.Shell\$HomeActivity'$/)
  })
})

describe("amStartError", () => {
  // As am printed them on a Galaxy A04e (Android 14), exit code 0 both times.
  it("finds the error am writes to stderr", () => {
    const stderr = "Error type 3\n" +
      "Error: Activity class {com.android.settings/com.android.settings.DoesNotExist} does not exist.\n"
    expect(amStartError("Starting: Intent { ... }\n", stderr)).toBe(
      "Error type 3 Error: Activity class {com.android.settings/com.android.settings.DoesNotExist} does not exist."
    )
  })

  it("does not treat a warning as a failure", () => {
    const stderr = "Warning: Activity not started, its current task has been brought to the front\n"
    expect(amStartError("Starting: Intent { ... }\n", stderr)).toBeNull()
  })
})
