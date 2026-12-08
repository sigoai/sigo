import { describe, expect, test } from "vitest";

import {
  defaultSection,
  resolveSection,
  settingsParamSchema,
  settingsSections,
} from "./settings-links.ts";

// Which settings sections each shell exposes and which opens by default: desktop (Host + local), local browser (local), and hosted Web (neither).

const desktop = { host: true, local: true };
const localBrowser = { host: false, local: true };
const hosted = { host: false, local: false };

describe("settings sections", () => {
  test("includes general only when connected to a local environment, and always includes plan", () => {
    expect(settingsSections(true)).toEqual([
      "general",
      "appearance",
      "keyboard",
      "account",
      "plan",
    ]);
    expect(settingsSections(false)).toEqual(["appearance", "keyboard", "account", "plan"]);
  });

  test("all three shells can open keyboard and plan settings deep links", () => {
    const keyboard = settingsParamSchema.parse("keyboard");
    const plan = settingsParamSchema.parse("plan");
    expect(
      [desktop, localBrowser, hosted].map((shell) => keyboard && resolveSection(keyboard, shell)),
    ).toEqual(["keyboard", "keyboard", "keyboard"]);
    expect(
      [desktop, localBrowser, hosted].map((shell) => plan && resolveSection(plan, shell)),
    ).toEqual(["plan", "plan", "plan"]);
  });

  test("default section is general on desktop and appearance in browsers", () => {
    expect(defaultSection(desktop)).toBe("general");
    expect(defaultSection(localBrowser)).toBe("appearance");
    expect(defaultSection(hosted)).toBe("appearance");
  });

  test("unsupported sections fall back to default while valid ones stay as-is", () => {
    expect(resolveSection("general", hosted)).toBe("appearance");
    expect(resolveSection("general", localBrowser)).toBe("general");
    expect(resolveSection("account", hosted)).toBe("account");
    expect(resolveSection("plan", hosted)).toBe("plan");
  });
});
