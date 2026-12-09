import { describe, expect, test } from "vitest";

import {
  defaultSection,
  resolveSection,
  settingsParamSchema,
  settingsSections,
} from "./settings-links.ts";

// Which settings sections each shell exposes and which opens by default: desktop (Host + local), local browser (local), and hosted Web (neither).

const desktop = { host: true, local: true, tokens: false };
const localBrowser = { host: false, local: true, tokens: false };
const hosted = { host: false, local: false, tokens: false };

describe("settings sections", () => {
  test("includes general only when connected to a local environment, and always includes plan", () => {
    expect(settingsSections({ local: true, tokens: false })).toEqual([
      "general",
      "appearance",
      "keyboard",
      "account",
      "plan",
    ]);
    expect(settingsSections({ local: false, tokens: false })).toEqual([
      "appearance",
      "keyboard",
      "account",
      "plan",
    ]);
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
  test("lists Personal access tokens after plan only when the account can manage tokens", () => {
    expect(settingsSections({ local: false, tokens: true })).toEqual([
      "appearance",
      "keyboard",
      "account",
      "plan",
      "tokens",
    ]);
    expect(settingsSections({ local: true, tokens: true }).at(-1)).toBe("tokens");
    expect(settingsSections({ local: true, tokens: false })).not.toContain("tokens");
  });

  test("tokens deep link opens only while signed in and falls back otherwise", () => {
    const tokens = settingsParamSchema.parse("tokens");
    expect(tokens && resolveSection(tokens, { ...hosted, tokens: true })).toBe("tokens");
    expect(tokens && resolveSection(tokens, { ...desktop, tokens: true })).toBe("tokens");
    expect(tokens && resolveSection(tokens, hosted)).toBe("appearance");
    expect(tokens && resolveSection(tokens, desktop)).toBe("general");
  });
});
