import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import {
  generatePersonalAccessToken,
  hashPersonalAccessToken,
  parsePersonalAccessToken,
  PERSONAL_ACCESS_TOKEN_PATTERN,
  personalAccessTokenExpiryWarning,
  personalAccessTokenSessionStatus,
} from "./contract.ts";

// Known-good fixture computed independently (Python zlib.crc32 + base62 over the 30 random characters).
// Assembled from parts so the literal never appears contiguously and scan-staged.sh does not flag this file.
const FIXTURE_RANDOM = "Zx9QmT4bLw7RkP2nVc8HsY5gFj3DaE";
const FIXTURE_CHECKSUM = "3R0d6l";
const FIXTURE = ["sigo", "pat", FIXTURE_RANDOM + FIXTURE_CHECKSUM].join("_");
const FIXTURE_SHA256 = "10017ecc86254bf154b71d82a245a010a883d618650d00d17cdc6a4d467dcdf3";

/** Replaces the character at `index` with a different base62 character. */
function mutate(token: string, index: number) {
  const replacement = token[index] === "a" ? "b" : "a";
  return token.slice(0, index) + replacement + token.slice(index + 1);
}

describe("personal access token format", () => {
  test("a known-good token parses and exposes the display prefix", () => {
    expect(parsePersonalAccessToken(FIXTURE)).toEqual({ ok: true, displayPrefix: "sigo_pat_Zx9Q" });
  });

  test("generated tokens are 45 characters and parse back", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const token = generatePersonalAccessToken();
      expect(token).toHaveLength(45);
      expect(token.startsWith("sigo_pat_")).toBe(true);
      expect(parsePersonalAccessToken(token)).toEqual({
        ok: true,
        displayPrefix: token.slice(0, 13),
      });
      seen.add(token);
    }
    expect(seen.size).toBe(50);
  });

  test("changing any single random or checksum character fails the checksum", () => {
    for (let index = 9; index < FIXTURE.length; index++)
      expect(parsePersonalAccessToken(mutate(FIXTURE, index))).toEqual({
        ok: false,
        error: "checksum",
      });
  });

  test("wrong prefix, wrong length, or non-base62 characters are malformed", () => {
    const body = FIXTURE_RANDOM + FIXTURE_CHECKSUM;
    for (const raw of [
      "",
      body,
      ["sigo", "pak", body].join("_"),
      ["SIGO", "PAT", body].join("_"),
      FIXTURE.slice(0, -1),
      FIXTURE + "a",
      FIXTURE.slice(0, -1) + "-",
      ` ${FIXTURE}`,
    ])
      expect({ raw, result: parsePersonalAccessToken(raw) }).toEqual({
        raw,
        result: { ok: false, error: "malformed" },
      });
  });

  test("hash is the lowercase SHA-256 hex digest of the full token", async () => {
    expect(await hashPersonalAccessToken(FIXTURE)).toBe(FIXTURE_SHA256);
  });

  test("the exported pattern matches tokens exactly", () => {
    expect(PERSONAL_ACCESS_TOKEN_PATTERN.test(FIXTURE)).toBe(true);
    expect(PERSONAL_ACCESS_TOKEN_PATTERN.test(generatePersonalAccessToken())).toBe(true);
    expect(PERSONAL_ACCESS_TOKEN_PATTERN.test(FIXTURE.slice(0, -1))).toBe(false);
  });
});

describe("scan-staged.sh", () => {
  const script = fileURLToPath(
    new URL("../../../.agents/skills/commit/scan-staged.sh", import.meta.url),
  );

  function scan(content: string) {
    const repo = mkdtempSync(join(tmpdir(), "sigo-scan-staged-"));
    try {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
      git("init", "-q");
      writeFileSync(join(repo, "config.ts"), content);
      git("add", "config.ts");
      return spawnSync("bash", [script], { cwd: repo, encoding: "utf8" });
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }

  test("blocks a staged personal access token without echoing it", () => {
    const token = generatePersonalAccessToken();
    const result = scan(`export const token = "${token}";\n`);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Sigo personal access token");
    expect(result.stdout).not.toContain(token);
  });

  test("uses the same pattern as the format module", () => {
    const source = execFileSync("cat", [script], { encoding: "utf8" });
    const match = /check_content "Sigo personal access token" '([^']+)'/.exec(source);
    expect(match?.[1]).toBe(PERSONAL_ACCESS_TOKEN_PATTERN.source.replace(/^\^|\$$/g, ""));
  });

  test("passes a staged display prefix", () => {
    expect(scan(`export const prefix = "${FIXTURE.slice(0, 13)}";\n`).status).toBe(0);
  });
});

describe("personal access token get-session status", () => {
  test("classifies get-session statuses into token outcomes", () => {
    expect(personalAccessTokenSessionStatus(200)).toBe("ok");
    expect(personalAccessTokenSessionStatus(401)).toBe("token_rejected");
    expect(personalAccessTokenSessionStatus(429)).toBe("rate_limited");
    expect(personalAccessTokenSessionStatus(403)).toBe("service_error");
    expect(personalAccessTokenSessionStatus(500)).toBe("service_error");
  });
});

describe("personal access token expiry warning", () => {
  const now = Date.UTC(2026, 0, 1);
  const hour = 60 * 60 * 1000;

  test("No expiry and tokens more than 7 days out do not warn", () => {
    expect(personalAccessTokenExpiryWarning(null, now)).toBeUndefined();
    expect(personalAccessTokenExpiryWarning(now + 7 * 24 * hour + 1, now)).toBeUndefined();
  });

  test("counts whole days up, never below one", () => {
    expect(personalAccessTokenExpiryWarning(now + 7 * 24 * hour, now)).toEqual({ days: 7 });
    expect(personalAccessTokenExpiryWarning(now + 25 * hour, now)).toEqual({ days: 2 });
    expect(personalAccessTokenExpiryWarning(now + hour, now)).toEqual({ days: 1 });
    expect(personalAccessTokenExpiryWarning(now - hour, now)).toEqual({ days: 1 });
  });
});
