import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, test } from "vitest";

import { NSH_VERSION } from "../../apps/desktop/scripts/nsh-cli.mjs";
import {
  NSH_SKILL_DIR,
  expectedTag,
  readUpstreamManifest,
  verifyVendoredSkill,
} from "../skills/nsh-skill.mjs";

describe("vendored NSH agent skill", () => {
  test("matches the NSH version the Desktop app builds with and is unmodified", () => {
    assert.equal(readUpstreamManifest().tag, expectedTag(NSH_VERSION));
    assert.deepEqual(verifyVendoredSkill(), []);
  });

  describe("verification", () => {
    let dir;

    beforeEach(() => {
      dir = join(mkdtempSync(join(tmpdir(), "nsh-skill-")), "nsh");
      cpSync(NSH_SKILL_DIR, dir, { recursive: true });
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    test("reports a local edit", () => {
      writeFileSync(join(dir, "SKILL.md"), "edited\n");
      assert.deepEqual(verifyVendoredSkill(dir), [
        "SKILL.md differs from upstream; do not edit vendored files",
      ]);
    });

    test("reports an added and a removed file", () => {
      writeFileSync(join(dir, "SIGO.md"), "local overrides\n");
      rmSync(join(dir, "references", "tsx.md"));
      assert.deepEqual(verifyVendoredSkill(dir), [
        "references/tsx.md is missing",
        "SIGO.md is not part of the upstream skill",
      ]);
    });

    test("reports a pin that lags NSH_VERSION", () => {
      assert.deepEqual(verifyVendoredSkill(dir, "99.0.0"), [
        `pinned to ${expectedTag(NSH_VERSION)} but NSH_VERSION is 99.0.0; run pnpm skills:sync-nsh`,
      ]);
    });
  });
});
