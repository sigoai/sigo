import type { SqliteStore } from "@sigo/sqlite-store";

import type { ExplainerVersion } from "./contract.ts";
import type { PublicLinkReview, PublicLinkState } from "./public-link-contract.ts";
import { buildPublicReview, reviewDigest } from "./public-review-preview.ts";
import type { ExplainerResult } from "./server.ts";

export async function storePublicPreview(
  sqlite: SqliteStore,
  read: (id: string, version: number) => Promise<ExplainerResult<ExplainerVersion>>,
  id: string,
  latest: number,
  byline: string | null,
  acknowledged: PublicLinkState | null,
  requestId: string | null,
): Promise<ExplainerResult<PublicLinkReview>> {
  const version = await read(id, latest);
  if (!version.ok) return version;
  try {
    let baseline: ExplainerVersion | undefined;
    if (acknowledged && acknowledged.version !== latest) {
      const prior = await read(id, acknowledged.version);
      if (!prior.ok) return prior;
      baseline = prior.value;
    }
    const review = buildPublicReview(version.value, byline, baseline);
    sqlite.run(
      "INSERT OR REPLACE INTO explainerpublic_reviews VALUES (?, ?, ?, ?, ?, ?)",
      id,
      review.token,
      latest,
      byline,
      await reviewDigest(version.value, byline),
      requestId,
    );
    return { ok: true, value: review };
  } catch {
    return { ok: false, code: "STORAGE_UNAVAILABLE" };
  }
}
