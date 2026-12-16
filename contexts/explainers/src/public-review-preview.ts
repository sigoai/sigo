import { serialize } from "parse5";

import type { ExplainerVersion } from "./contract.ts";
import type {
  PublicExplainerCopy,
  PublicLinkReview,
  PublicReviewComparison,
} from "./public-link-contract.ts";
import { checkPublicReview } from "./public-review-check.ts";
import {
  publicExplainerDocument,
  publicReviewComparison,
  publicReviewDocument,
} from "./reader-document.ts";

export const PROOF_PREFIX = "public-review-v1:";

export function matchesPublicReviewCopy(
  copy: PublicExplainerCopy,
  version: ExplainerVersion,
  byline: string | null,
): boolean {
  return (
    copy.version === version.version &&
    copy.title === version.title &&
    copy.publishedAt === version.publishedAt &&
    copy.byline === byline
  );
}

export async function reviewDigest(
  version: ExplainerVersion,
  byline: string | null,
  rendered: string = publicExplainerDocument(version.html),
): Promise<string> {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      JSON.stringify([
        version.version,
        version.publishedAt,
        version.title,
        version.html,
        byline,
        rendered,
      ]),
    ),
  );
  return PROOF_PREFIX + btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

export function buildPublicReview(
  version: ExplainerVersion,
  byline: string | null,
  baseline: ExplainerVersion | undefined,
): PublicLinkReview {
  const scan = checkPublicReview(version.html, version.title, byline);
  let comparison: PublicReviewComparison | null = null;
  if (baseline) {
    const prior = checkPublicReview(baseline.html, baseline.title, null);
    comparison = {
      version: baseline.version,
      ...publicReviewComparison(serialize(prior.document), serialize(scan.document)),
    };
  }
  const html =
    scan.findings.length === 0
      ? publicExplainerDocument(version.html)
      : publicReviewDocument(scan.document, {
          byNode: scan.markers,
          ids: new Set(scan.findings.map(({ id }) => id)),
        });
  return {
    token: crypto.randomUUID(),
    html,
    version: version.version,
    publishedAt: version.publishedAt,
    title: scan.title,
    byline: scan.byline,
    findings: scan.findings,
    blocked: scan.blocked,
    comparison,
  };
}
