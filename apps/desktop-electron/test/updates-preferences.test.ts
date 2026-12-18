import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  DEFAULT_UPDATE_PREFERENCES,
  readUpdatePreferences,
  UPDATE_PREFERENCES_FILENAME,
  writeUpdatePreferences,
} from "../src/update-preferences.ts";

describe("desktop update-preferences persistence", () => {
  let root: string;
  let filePath: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sigo-update-prefs-"));
    filePath = join(root, UPDATE_PREFERENCES_FILENAME);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("returns default preferences when the file does not exist", () => {
    expect(readUpdatePreferences(filePath)).toEqual({ autoDownload: true });
    expect(DEFAULT_UPDATE_PREFERENCES).toEqual({ autoDownload: true });
  });

  test("persists autoDownload and dismissedVersion with mode 0600 and reads them back", () => {
    const nestedPath = join(root, "user-data", UPDATE_PREFERENCES_FILENAME);
    writeUpdatePreferences(nestedPath, { autoDownload: false, dismissedVersion: "0.2.0" });

    expect(JSON.parse(readFileSync(nestedPath, "utf8"))).toEqual({
      autoDownload: false,
      dismissedVersion: "0.2.0",
    });
    expect(process.platform === "win32" ? 0o600 : statSync(nestedPath).mode & 0o777).toBe(0o600);
    expect(readUpdatePreferences(nestedPath)).toEqual({
      autoDownload: false,
      dismissedVersion: "0.2.0",
    });

    // Updating without dismissedVersion omits the field cleanly and preserves 0600 mode.
    writeUpdatePreferences(nestedPath, { autoDownload: true });
    expect(JSON.parse(readFileSync(nestedPath, "utf8"))).toEqual({ autoDownload: true });
    expect(process.platform === "win32" ? 0o600 : statSync(nestedPath).mode & 0o777).toBe(0o600);
    expect(readUpdatePreferences(nestedPath)).toEqual({ autoDownload: true });
  });

  test("tightens permissions to 0600 when overwriting an existing file", () => {
    writeFileSync(filePath, JSON.stringify({ autoDownload: true }), { mode: 0o644 });
    writeUpdatePreferences(filePath, { autoDownload: false });
    expect(process.platform === "win32" ? 0o600 : statSync(filePath).mode & 0o777).toBe(0o600);
    expect(readUpdatePreferences(filePath)).toEqual({ autoDownload: false });
  });

  test("falls back to defaults on corrupt JSON or invalid field shapes", () => {
    writeFileSync(filePath, "{broken-json");
    expect(readUpdatePreferences(filePath)).toEqual({ autoDownload: true });

    writeFileSync(filePath, JSON.stringify({ autoDownload: "yes" }));
    expect(readUpdatePreferences(filePath)).toEqual({ autoDownload: true });

    writeFileSync(filePath, JSON.stringify({ autoDownload: false, dismissedVersion: "0.0.0" }));
    expect(readUpdatePreferences(filePath)).toEqual({ autoDownload: true });

    writeFileSync(filePath, JSON.stringify({ autoDownload: false, dismissedVersion: "v0.2.0" }));
    expect(readUpdatePreferences(filePath)).toEqual({ autoDownload: true });
  });
});
