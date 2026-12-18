import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import {
  PUBLIC_REVIEW_BRIDGE,
  PUBLIC_REVIEW_BRIDGE_HASH,
} from "../../contexts/explainers/src/public-review-bridge.ts";
import {
  EXPLAINER_OVERLAY_BRIDGE,
  EXPLAINER_OVERLAY_HASH,
  EXPLAINER_READER_BRIDGE,
  EXPLAINER_READER_HASH,
  MOBILE_EXPLAINER_READER_BRIDGE,
  MOBILE_EXPLAINER_READER_HASH,
} from "../../contexts/explainers/src/reader-bridge.ts";
import { staticExplainerDocument } from "../../contexts/explainers/src/reader-document.ts";

it("matches the reader script hashes and confines frame Escape to the private overlay", () => {
  for (const [script, hash] of [
    [EXPLAINER_READER_BRIDGE, EXPLAINER_READER_HASH],
    [EXPLAINER_OVERLAY_BRIDGE, EXPLAINER_OVERLAY_HASH],
    [MOBILE_EXPLAINER_READER_BRIDGE, MOBILE_EXPLAINER_READER_HASH],
    [PUBLIC_REVIEW_BRIDGE, PUBLIC_REVIEW_BRIDGE_HASH],
  ]) {
    expect("sha256-" + createHash("sha256").update(script).digest("base64")).toBe(hash);
  }
  const ordinary = staticExplainerDocument("<h1>Publication</h1>", 0);
  expect(ordinary).toContain(EXPLAINER_READER_HASH);
  expect(ordinary).not.toContain("explainer-escape");
  expect(MOBILE_EXPLAINER_READER_BRIDGE).not.toContain("explainer-escape");
  expect(PUBLIC_REVIEW_BRIDGE).not.toContain("explainer-escape");
  const overlay = staticExplainerDocument("<h1>Publication</h1>", 0, undefined, false, true);
  expect(overlay).toContain(EXPLAINER_OVERLAY_HASH);
  expect(overlay).toContain("explainer-escape");
  for (const path of [
    "../../apps/web/public/_headers",
    "../../apps/desktop-electron/src/workbench-headers.ts",
  ]) {
    const policy = readFileSync(new URL(path, import.meta.url), "utf8");
    expect(policy).toContain(`'${EXPLAINER_OVERLAY_HASH}'`);
    expect(policy).toContain(`'${EXPLAINER_READER_HASH}'`);
    expect(policy).toContain(`'${PUBLIC_REVIEW_BRIDGE_HASH}'`);
  }
});
