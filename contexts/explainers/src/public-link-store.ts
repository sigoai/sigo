import type { NamespaceMigrationSet, SqliteStore } from "@sigo/sqlite-store";
import type { SyncStore } from "@sigo/sync-store";
import { z } from "zod";

import type { ExplainerVersion } from "./contract.ts";
import {
  type PublicExplainerCopy,
  type PublicLinkCommand,
  type PublicLinkReview,
  type PublicLinkState,
  type PublicLinkSummary,
} from "./public-link-contract.ts";
import {
  applyPublicRemoval,
  beginPublicRemoval,
  pendingPublicRemovals,
  readPublicRemoval,
  type PublicRemoval,
  type PublicRemovalReceipt,
} from "./public-removal-store.ts";
import { checkPublicReview } from "./public-review-check.ts";
import { buildPublicReview, PROOF_PREFIX, reviewDigest } from "./public-review-preview.ts";
import { publicExplainerDocument } from "./reader-document.ts";
import type { ExplainerResult } from "./server.ts";

export const PUBLIC_LINK_ALARM = "public-link-projection";
const RETRY_MS = 30_000;
const COPY_PENDING = 1;
const REVOCATION_PENDING = 2;

export const publicLinkMigrations: NamespaceMigrationSet = {
  namespace: "explainerpublic",
  prefix: "explainerpublic_",
  migrations: [
    {
      version: 1,
      name: "create_public_links",
      sql: `
    CREATE TABLE explainerpublic_links (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      version INTEGER NOT NULL,
      byline TEXT,
      preview_digest TEXT NOT NULL,
      pending INTEGER NOT NULL,
      previous_slug TEXT,
      acknowledged_slug TEXT,
      acknowledged_version INTEGER
    );
    CREATE TABLE explainerpublic_reviews (
      id TEXT PRIMARY KEY,
      token TEXT NOT NULL,
      version INTEGER NOT NULL,
      byline TEXT,
      preview_digest TEXT NOT NULL
    );
  `,
    },
  ],
};

const rowSchema = z.object({
  id: z.uuid(),
  slug: z.uuid(),
  version: z.number(),
  byline: z.string().nullable(),
  digest: z.string(),
  pending: z.number(),
  previousSlug: z.uuid().nullable(),
  acknowledgedSlug: z.uuid().nullable(),
  acknowledgedVersion: z.number().nullable(),
});
const reviewSchema = z.object({
  digest: z.string(),
  token: z.uuid(),
  version: z.number(),
  byline: z.string().nullable(),
});
const columns =
  "id, slug, version, byline, preview_digest AS digest, pending, previous_slug AS previousSlug, acknowledged_slug AS acknowledgedSlug, acknowledged_version AS acknowledgedVersion";

export interface PublicExplainerBucket {
  get(slug: string): Promise<PublicExplainerCopy | undefined>;
  put(slug: string, value: PublicExplainerCopy, explainerId: string): Promise<void>;
  remove(id: string, slugs: string[]): Promise<void>;
  delete(slug: string): Promise<void>;
}

type ReadVersion = (id: string, version: number) => Promise<ExplainerResult<ExplainerVersion>>;

export class ExplainerPublicLinks {
  private readonly sqlite: SqliteStore;
  private readonly sync: SyncStore;
  private readonly bucket: PublicExplainerBucket | undefined;
  private readonly read: ReadVersion;

  constructor({
    sqlite,
    sync,
    bucket,
    read,
  }: {
    sqlite: SqliteStore;
    sync: SyncStore;
    bucket: PublicExplainerBucket | undefined;
    read: ReadVersion;
  }) {
    this.sqlite = sqlite;
    this.sync = sync;
    this.bucket = bucket;
    this.read = read;
  }

  private row(id: string) {
    const row = this.sqlite.get(`SELECT ${columns} FROM explainerpublic_links WHERE id = ?`, id);
    return row && rowSchema.parse(row);
  }

  state(id: string): PublicLinkState | null {
    if (this.removedAt(id) !== null) return null;
    const row = this.row(id);
    return row?.acknowledgedSlug && row.acknowledgedVersion
      ? { slug: row.acknowledgedSlug, version: row.acknowledgedVersion }
      : null;
  }

  status(id: string, latest: number): ExplainerResult<PublicLinkSummary> {
    return { ok: true, value: { latest, link: this.state(id), removedAt: this.removedAt(id) } };
  }

  private removedAt(id: string): number | null {
    const removal = readPublicRemoval(this.sqlite, id);
    return removal?.applied ? removal.removedAt : null;
  }

  async takeDown(
    id: string,
    decisionId: string,
    reportedSlug: string,
  ): Promise<PublicRemovalReceipt | null> {
    const removal = await beginPublicRemoval(
      this.sqlite,
      this.sync,
      { id, decisionId, reportedSlug },
      PUBLIC_LINK_ALARM,
      RETRY_MS,
    );
    const appliedAt = removal.applied ? removal.removedAt : await this.applyRemoval(removal);
    return appliedAt === null ? null : { decisionId: removal.decisionId, removedAt: appliedAt };
  }

  private applyRemoval(removal: PublicRemoval): Promise<number | null> {
    const row = this.row(removal.id);
    return applyPublicRemoval(this.sqlite, this.bucket, removal, [
      row?.slug,
      row?.acknowledgedSlug,
      row?.previousSlug,
      removal.reportedSlug,
    ]);
  }

  async change(
    id: string,
    latest: number,
    command: PublicLinkCommand,
    name: string | null,
  ): Promise<ExplainerResult<PublicLinkReview | PublicLinkState | null>> {
    if (readPublicRemoval(this.sqlite, id))
      return { ok: false, code: "PUBLIC_LINK_REMOVED" } as const;
    if (!this.bucket) return { ok: false, code: "STORAGE_UNAVAILABLE" };
    let row = this.row(id);
    if (row?.pending && command.action !== "off") {
      if (!(await this.reconcile(row))) return { ok: false, code: "STORAGE_UNAVAILABLE" };
      row = this.row(id);
    }
    if (command.action === "review") {
      return this.review(id, latest, command.author ? name : null, this.state(id));
    }
    if (command.action === "approve") {
      const stored = this.sqlite.get(
        "SELECT token, version, byline, preview_digest AS digest FROM explainerpublic_reviews WHERE id = ?",
        id,
      );
      const review = stored && reviewSchema.parse(stored);
      if (
        !review ||
        !review.digest.startsWith(PROOF_PREFIX) ||
        review.token !== command.token ||
        review.version !== command.version ||
        latest !== command.version
      )
        return { ok: false, code: "VERSION_CONFLICT" } as const;
      const source = await this.checkedSource(id, latest, review.byline);
      if (!source.ok) return source;
      if (source.value !== review.digest) return { ok: false, code: "VERSION_CONFLICT" };
      await this.enqueue(
        id,
        row?.slug ?? crypto.randomUUID(),
        latest,
        review.byline,
        review.digest,
        row?.previousSlug ?? null,
      );
    } else {
      if (
        !row ||
        row.acknowledgedSlug !== command.slug ||
        row.acknowledgedVersion !== command.version
      )
        return { ok: false, code: "VERSION_CONFLICT" } as const;
      if (command.action === "off") {
        if (!(await this.revoke(id, true)))
          return { ok: false, code: "STORAGE_UNAVAILABLE" } as const;
      } else {
        try {
          const copy = await this.bucket.get(row.slug);
          if (!copy) return { ok: false, code: "VERSION_CONFLICT" } as const;
          const source = await this.checkedSource(id, command.version, row.byline, copy);
          if (!source.ok) return source;
          if (source.value !== row.digest) return { ok: false, code: "VERSION_CONFLICT" };
          await this.enqueue(
            id,
            crypto.randomUUID(),
            command.version,
            row.byline,
            row.digest,
            row.slug,
          );
        } catch {
          return { ok: false, code: "STORAGE_UNAVAILABLE" };
        }
      }
    }
    const next = this.row(id);
    if (next?.pending && !(await this.reconcile(next)))
      return { ok: false, code: "STORAGE_UNAVAILABLE" } as const;
    return { ok: true, value: this.state(id) } as const;
  }

  private async review(
    id: string,
    latest: number,
    byline: string | null,
    acknowledged: PublicLinkState | null,
  ): Promise<ExplainerResult<PublicLinkReview>> {
    const version = await this.read(id, latest);
    if (!version.ok) return version;
    try {
      let baseline: ExplainerVersion | undefined;
      if (acknowledged && acknowledged.version !== latest) {
        const prior = await this.read(id, acknowledged.version);
        if (!prior.ok) return prior;
        baseline = prior.value;
      }
      const review = buildPublicReview(version.value, byline, baseline);
      this.sqlite.run(
        "INSERT OR REPLACE INTO explainerpublic_reviews VALUES (?, ?, ?, ?, ?)",
        id,
        review.token,
        latest,
        byline,
        await reviewDigest(version.value, byline),
      );
      return { ok: true, value: review };
    } catch {
      return { ok: false, code: "STORAGE_UNAVAILABLE" };
    }
  }

  private async checkedSource(
    id: string,
    version: number,
    byline: string | null,
    copy?: PublicExplainerCopy,
  ): Promise<ExplainerResult<string>> {
    const source = await this.read(id, version);
    if (!source.ok) return source;
    try {
      const scan = checkPublicReview(source.value.html, source.value.title, byline);
      if (scan.blocked) return { ok: false, code: "PUBLIC_REVIEW_BLOCKED" };
      if (copy && !this.matchesVersion(copy, source.value, byline))
        return { ok: false, code: "VERSION_CONFLICT" };
      return { ok: true, value: await reviewDigest(source.value, byline, copy?.html) };
    } catch {
      return { ok: false, code: "STORAGE_UNAVAILABLE" };
    }
  }

  async revoke(id: string, keepAddress = false): Promise<boolean> {
    const removal = readPublicRemoval(this.sqlite, id);
    if (removal) return removal.applied !== 0 || (await this.applyRemoval(removal)) !== null;
    const row = this.row(id);
    if (row && row.pending !== REVOCATION_PENDING) {
      const now = Date.now();
      await this.sync.write(now, (system) => {
        system.tx.run(
          "UPDATE explainerpublic_links SET pending = ? WHERE id = ?",
          REVOCATION_PENDING,
          id,
        );
        system.scheduleAlarm(PUBLIC_LINK_ALARM, now + RETRY_MS);
      });
    }
    try {
      if (row) {
        if (!this.bucket) return false;
        if (row.previousSlug) await this.bucket.delete(row.previousSlug);
        await this.bucket.delete(row.slug);
      }
    } catch {
      return false;
    }
    this.sqlite.transaction((tx) => {
      if (keepAddress) {
        tx.run(
          `UPDATE explainerpublic_links SET pending = 0, previous_slug = NULL,
          acknowledged_slug = NULL, acknowledged_version = NULL, byline = NULL WHERE id = ?`,
          id,
        );
      } else {
        tx.run("DELETE FROM explainerpublic_links WHERE id = ?", id);
      }
      tx.run("DELETE FROM explainerpublic_reviews WHERE id = ?", id);
    });
    return true;
  }

  async revokeAll(): Promise<void> {
    for (const input of this.sqlite.all("SELECT id FROM explainerpublic_links")) {
      const { id } = z.object({ id: z.uuid() }).parse(input);
      if (!(await this.revoke(id))) throw new Error("Public Explainer copy could not be revoked");
    }
    this.sqlite.run("DELETE FROM explainerpublic_reviews");
  }

  async flush(): Promise<boolean> {
    let retry = false;
    for (const removal of pendingPublicRemovals(this.sqlite)) {
      retry = (await this.applyRemoval(removal)) === null || retry;
    }
    const rows = z
      .array(rowSchema)
      .parse(this.sqlite.all(`SELECT ${columns} FROM explainerpublic_links WHERE pending != 0`));
    for (const row of rows) {
      if (!readPublicRemoval(this.sqlite, row.id)) retry = !(await this.reconcile(row)) || retry;
    }
    return retry;
  }

  private async enqueue(
    id: string,
    slug: string,
    version: number,
    byline: string | null,
    digest: string,
    previousSlug: string | null,
  ) {
    const now = Date.now();
    await this.sync.write(now, (system) => {
      system.tx.run(
        `INSERT INTO explainerpublic_links (id, slug, version, byline, preview_digest, pending, previous_slug)
         VALUES (?, ?, ?, ?, ?, ${COPY_PENDING}, ?)
         ON CONFLICT (id) DO UPDATE SET slug = excluded.slug, version = excluded.version,
           byline = excluded.byline, preview_digest = excluded.preview_digest, pending = ${COPY_PENDING}, previous_slug = excluded.previous_slug`,
        id,
        slug,
        version,
        byline,
        digest,
        previousSlug,
      );
      system.tx.run("DELETE FROM explainerpublic_reviews WHERE id = ?", id);
      system.scheduleAlarm(PUBLIC_LINK_ALARM, now + RETRY_MS);
    });
  }

  private reconcile(row: z.infer<typeof rowSchema>): Promise<boolean> {
    return row.pending === REVOCATION_PENDING ? this.revoke(row.id, true) : this.project(row);
  }

  private async project(row: z.infer<typeof rowSchema>): Promise<boolean> {
    if (!this.bucket) return false;
    if (!row.digest.startsWith(PROOF_PREFIX)) return this.revoke(row.id, true);
    try {
      const version = await this.read(row.id, row.version);
      if (!version.ok) return false;
      const scan = checkPublicReview(version.value.html, version.value.title, row.byline);
      if (scan.blocked) return this.revoke(row.id, true);
      const copy = row.previousSlug
        ? ((await this.bucket.get(row.previousSlug)) ?? (await this.bucket.get(row.slug)))
        : this.copy(version.value, row.byline);
      if (!copy || !this.matchesVersion(copy, version.value, row.byline)) return false;
      if ((await reviewDigest(version.value, row.byline, copy.html)) !== row.digest)
        return row.previousSlug ? false : this.revoke(row.id, true);
      await this.bucket.put(row.slug, copy, row.id);
      if (row.previousSlug) await this.bucket.delete(row.previousSlug);
    } catch {
      return false;
    }
    this.sqlite.run(
      "UPDATE explainerpublic_links SET pending = 0, previous_slug = NULL, acknowledged_slug = slug, acknowledged_version = version WHERE id = ?",
      row.id,
    );
    return true;
  }

  private matchesVersion(
    copy: PublicExplainerCopy,
    version: ExplainerVersion,
    byline: string | null,
  ) {
    return (
      copy.version === version.version &&
      copy.title === version.title &&
      copy.publishedAt === version.publishedAt &&
      copy.byline === byline
    );
  }

  private copy(version: ExplainerVersion, byline: string | null): PublicExplainerCopy {
    return {
      title: version.title,
      version: version.version,
      publishedAt: version.publishedAt,
      html: publicExplainerDocument(version.html),
      byline,
    };
  }
}
