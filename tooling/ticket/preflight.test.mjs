import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test } from "vitest";

import { designPreflight, ticketPreflight } from "./preflight.mjs";

test("preflight verifies English & legacy Chinese spec hashes, emits render command, and leaves device unverified", () => {
  const root = mkdtempSync(join(tmpdir(), "sigo-preflight-"));
  try {
    mkdirSync(join(root, "docs/design/export"), { recursive: true });
    const hash = (s) => `sha256:${createHash("sha256").update(s).digest("hex").slice(0, 16)}`;
    writeFileSync(join(root, "docs/design/Board.dc.html"), "board");
    writeFileSync(
      join(root, "docs/design/export/Board.spec.md"),
      `- Source hash: \`${hash("board")}\`\n| x | dark | \`Board/a.dark.png\` |\n| x | light | \`Board/a.light.png\` |`,
    );

    const { boards, plan } = ticketPreflight(root, {
      description: "Compare Board design board and physical device",
    });
    assert.deepEqual(boards, ["Board"]);
    assert.equal(plan, true);

    const legacyPlan = ticketPreflight(root, { description: "对照 Board 画板及 Herdr App" });
    assert.deepEqual(legacyPlan.boards, ["Board"]);
    assert.equal(legacyPlan.plan, true);

    assert.deepEqual(ticketPreflight(root, { description: "BoardExtra" }), {
      boards: [],
      plan: false,
      designReview: false,
    });

    const report = designPreflight(root, boards);
    assert.match(report, /Board: source sha256:\w+; spec matches/);
    assert.match(report, /2 state screenshots: pnpm design:render Board/);
    assert.match(report, /Device & platform availability: unverified/);

    // Also verify the legacy Chinese source-hash label in exported specs stays recognized.
    writeFileSync(
      join(root, "docs/design/export/Board.spec.md"),
      `- 源码哈希：\`${hash("board")}\`\n| x | dark | \`Board/a.dark.png\` |`,
    );
    assert.match(designPreflight(root, ["Board"]), /Board: source sha256:\w+; spec matches/);

    writeFileSync(join(root, "docs/design/Board.dc.html"), "changed");
    assert.match(designPreflight(root, ["Board"]), /spec mismatch; run pnpm design:generate first/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
