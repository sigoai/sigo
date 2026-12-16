import { createHash } from "node:crypto";

import { expect, it } from "vitest";

import {
  mobileExplainerDocument,
  mobileExplainerReviewDocument,
} from "../../contexts/explainers/src/mobile-reader-document.ts";
import {
  publicExplainerDocument,
  publicReviewComparison,
  staticExplainerDocument,
} from "../../contexts/explainers/src/reader-document.ts";

function digest(document) {
  return createHash("sha256").update(document).digest("hex");
}

it("preserves the released Explainer document bytes when adding the mobile bridge", () => {
  const fixture = "<h1>Public fixture</h1>";
  const comparison = publicReviewComparison("<p>Before</p>", "<p>After</p>").html;
  expect(digest(publicExplainerDocument(fixture))).toBe(
    "7b3802e79952d020e7d9b1b75fdf26e8ae0212b0d0f8cc4f9226531ce138477d",
  );
  expect(digest(staticExplainerDocument(fixture, 4, "Public"))).toBe(
    "929400ae3c0fbd519dace4bc9e3269f8c54521909c9eac13abb106e9e93cf8fd",
  );
  expect(digest(comparison)).toBe(
    "7d443a41f8df550476810c46616a566e82db6c318b69a4c1058272c239d76818",
  );
  expect(mobileExplainerReviewDocument(comparison, 1)).toContain(
    "sha256-r8ZpELWxYY/C9VyWCH0y3fEU40DHx5vtDvGvUSn7S3w=",
  );
});

it("allows only the exact mobile selection bridge to execute in the mobile reader", () => {
  const mobile = mobileExplainerDocument("<p>Example</p>", undefined, 1);
  const inner = mobile
    .match(/srcdoc="([^"]*)"/)?.[1]
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");
  expect(inner).toContain('document.addEventListener("selectionchange"');
  const script = inner.match(/<script>([\s\S]+)<\/script>/)?.[1];
  const hash = createHash("sha256").update(script).digest("base64");
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/;
  expect(inner.match(policy)?.[1]).toContain(`script-src 'sha256-${hash}'`);
  expect(mobile.match(policy)?.[1]).toContain(`script-src 'nonce-sigo-reader' 'sha256-${hash}'`);
});
