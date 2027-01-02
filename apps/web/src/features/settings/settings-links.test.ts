import { describe, expect, test } from "vitest";

import {
  defaultSection,
  resolveSection,
  settingsParamSchema,
  OPEN_SETTINGS_PAGE_COMMAND,
  settingsPaletteItems,
  settingsSections,
} from "./settings-links.ts";

// Which settings sections each shell exposes and which opens by default: desktop (Host + local), local browser (local), and hosted Web (neither).

const desktop = { host: true, local: true, tokens: false, signedIn: false };
const localBrowser = { host: false, local: true, tokens: false, signedIn: false };
const hosted = { host: false, local: false, tokens: false, signedIn: false };

describe("settings sections", () => {
  test("lists Devices after Keyboard and keeps the account at the end", () => {
    expect(settingsSections({ local: false, signedIn: true })).toEqual([
      "appearance",
      "keyboard",
      "devices",
      "models",
      "connectors",
      "account",
    ]);
    expect(settingsSections({ local: true, signedIn: false })).not.toContain("devices");
  });

  test("all three shells can open keyboard, plan, and models settings deep links", () => {
    const keyboard = settingsParamSchema.parse("keyboard");
    const plan = settingsParamSchema.parse("plan");
    const models = settingsParamSchema.parse("models");
    expect(
      [desktop, localBrowser, hosted].map((shell) => keyboard && resolveSection(keyboard, shell)),
    ).toEqual(["keyboard", "keyboard", "keyboard"]);
    expect(
      [desktop, localBrowser, hosted].map((shell) => plan && resolveSection(plan, shell)),
    ).toEqual(["plan", "plan", "plan"]);
    expect(
      [desktop, localBrowser, hosted].map((shell) => models && resolveSection(models, shell)),
    ).toEqual(["models", "models", "models"]);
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
  test("account pages remain reachable without separate navigation rows", () => {
    expect(settingsSections({ local: false, signedIn: true })).not.toContain("tokens");
    expect(resolveSection("devices", hosted)).toBe("appearance");
    expect(resolveSection("devices", { ...hosted, signedIn: true })).toBe("devices");
  });

  test("tokens deep link opens only while signed in and falls back otherwise", () => {
    const tokens = settingsParamSchema.parse("tokens");
    expect(tokens && resolveSection(tokens, { ...hosted, tokens: true })).toBe("tokens");
    expect(tokens && resolveSection(tokens, { ...desktop, tokens: true })).toBe("tokens");
    expect(tokens && resolveSection(tokens, hosted)).toBe("appearance");
    expect(tokens && resolveSection(tokens, desktop)).toBe("general");
  });
});

describe("settings page Palette items (SIGO-739)", () => {
  test("lists the shell's sections by their dialog names and matches the word Settings", () => {
    const items = settingsPaletteItems(settingsSections({ local: false, signedIn: true }));
    expect(items.map(({ title }) => title)).toEqual([
      "Appearance",
      "Keyboard",
      "Devices",
      "Models",
      "Connectors",
      "Account",
    ]);
    expect(items[1]).toEqual({
      ref: { kind: "settings-page", pageId: "keyboard" },
      title: "Keyboard",
      searchTerms: ["Settings"],
      primaryCommand: OPEN_SETTINGS_PAGE_COMMAND,
      enterable: false,
    });
  });
});
