import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  clearServiceOverride,
  readServiceOverride,
  SERVICE_ORIGIN_FILENAME,
  writeServiceOverride,
} from "../src/service-origin.ts";

describe("desktop service-origin persistence", () => {
  let root: string;
  let filePath: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sigo-service-origin-"));
    filePath = join(root, SERVICE_ORIGIN_FILENAME);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("returns undefined when no override file exists", () => {
    expect(readServiceOverride(filePath)).toBeUndefined();
  });

  test("persists https and loopback http origins with mode 0600 and reads them back", () => {
    const custom = new URL("https://sigo.example.com");
    writeServiceOverride(filePath, custom);
    expect(JSON.parse(readFileSync(filePath, "utf8"))).toEqual({
      service: "https://sigo.example.com",
    });
    expect(statSync(filePath).mode & 0o777).toBe(0o600);
    expect(readServiceOverride(filePath)?.origin).toBe("https://sigo.example.com");

    const loopback = new URL("http://127.0.0.1:8787");
    writeServiceOverride(filePath, loopback);
    expect(readServiceOverride(filePath)?.origin).toBe("http://127.0.0.1:8787");
  });

  test("rejects corrupt JSON, wrong shapes, non-https origins, and paths", () => {
    writeFileSync(filePath, "{not-json");
    expect(readServiceOverride(filePath)).toBeUndefined();

    writeFileSync(filePath, JSON.stringify({ service: 42 }));
    expect(readServiceOverride(filePath)).toBeUndefined();

    writeFileSync(filePath, JSON.stringify({ service: "http://sigo.example.com" }));
    expect(readServiceOverride(filePath)).toBeUndefined();

    writeFileSync(filePath, JSON.stringify({ service: "https://sigo.example.com/path" }));
    expect(readServiceOverride(filePath)).toBeUndefined();
  });

  test("clearServiceOverride deletes the file and is idempotent when missing", () => {
    writeServiceOverride(filePath, new URL("https://sigo.example.com"));
    clearServiceOverride(filePath);
    expect(readServiceOverride(filePath)).toBeUndefined();
    expect(() => clearServiceOverride(filePath)).not.toThrow();
  });
});
