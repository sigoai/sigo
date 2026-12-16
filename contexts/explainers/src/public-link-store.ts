import type { NamespaceMigrationSet, SqliteStore } from "@sigo/sqlite-store";
import type { SyncStore } from "@sigo/sync-store";
import { z } from "zod";

import type { ExplainerVersion } from "./contract.ts";
import {
  publicExplainerCopySchema,
  type PublicExplainerCopy,
  type PublicLinkCommand,
  type PublicLinkReview,
  type PublicLinkState,
  type PublicLinkSummary,
} from "./public-link-contract.ts";
import {
  pendingPublicRemovals,
  readPublicRemoval,
  type PublicRemoval,
  type PublicRemovalReceipt,
} from "./public-removal-store.ts";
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

async function previewDigest(copy: PublicExplainerCopy): Promise<string> {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(copy)),
  );
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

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
    let removal = readPublicRemoval(this.sqlite, id);
    if (!removal) {
      const now = Date.now();
      await this.sync.write(now, (system) => {
        system.tx.run(
          "INSERT INTO explainerremoval_state (id, decision_id, reported_slug, removed_at) VALUES (?, ?, ?, ?)",
          id,
          decisionId,
          reportedSlug,
          now,
        );
        system.tx.run("DELETE FROM explainerpublic_reviews WHERE id = ?", id);
        system.scheduleAlarm(PUBLIC_LINK_ALARM, now + RETRY_MS);
      });
      removal = { id, decisionId, reportedSlug, removedAt: now, applied: 0 };
    }
    const appliedAt = removal.applied ? removal.removedAt : await this.applyRemoval(removal);
    return appliedAt === null ? null : { decisionId: removal.decisionId, removedAt: appliedAt };
  }

  private async applyRemoval(removal: PublicRemoval): Promise<number | null> {
    if (!this.bucket) return null;
    const row = this.row(removal.id);
    const candidates = [row?.slug, row?.acknowledgedSlug, row?.previousSlug, removal.reportedSlug];
    const slugs = [...new Set(candidates.filter((slug) => typeof slug === "string"))];
    try {
      await this.bucket.remove(removal.id, slugs);
    } catch {
      return null;
    }
    const appliedAt = Date.now();
    this.sqlite.transaction((tx) => {
      tx.run(
        "UPDATE explainerremoval_state SET applied = 1, removed_at = ? WHERE id = ?",
        appliedAt,
        removal.id,
      );
      tx.run("DELETE FROM explainerpublic_links WHERE id = ?", removal.id);
    });
    return appliedAt;
  }

  async change(
    id: string,
    latest: number,
    command: PublicLinkCommand,
    name: string | null,
  ): Promise<ExplainerResult<PublicLinkReview | PublicLinkState | null>> {
    if (readPublicRemoval(this.sqlite, id))
      return { ok: false, code: "PUBLIC_LINK_REMOVED" } as const;
    if (!this.bucket) return { ok: false, code: "STORAGE_UNAVAILABLE" } as const;
    if (command.action === "review") {
      const body = await this.read(id, latest);
      if (!body.ok) return body;
      const token = crypto.randomUUID();
      const byline = command.author ? name : null;
      const copy = this.copy(body.value, byline);
      const digest = await previewDigest(copy);
      this.sqlite.run(
        "INSERT OR REPLACE INTO explainerpublic_reviews VALUES (?, ?, ?, ?, ?)",
        id,
        token,
        latest,
        byline,
        digest,
      );
      return { ok: true, value: { token, ...copy } } as const;
    }
    let row = this.row(id);
    if (row?.pending && command.action !== "off") {
      if (!(await this.reconcile(row))) return { ok: false, code: "STORAGE_UNAVAILABLE" } as const;
      row = this.row(id);
    }
    if (command.action === "approve") {
      const stored = this.sqlite.get(
        "SELECT token, version, byline, preview_digest AS digest FROM explainerpublic_reviews WHERE id = ?",
        id,
      );
      const review = stored && reviewSchema.parse(stored);
      if (
        !review ||
        review.token !== command.token ||
        review.version !== command.version ||
        latest !== command.version
      )
        return { ok: false, code: "VERSION_CONFLICT" } as const;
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
        await this.enqueue(id, crypto.randomUUID(), row.version, row.byline, row.digest, row.slug);
      }
    }
    const next = this.row(id);
    if (next?.pending && !(await this.reconcile(next)))
      return { ok: false, code: "STORAGE_UNAVAILABLE" } as const;
    return { ok: true, value: this.state(id) } as const;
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
    try {
      if (row.previousSlug) {
        const copy = (await this.bucket.get(row.previousSlug)) ?? (await this.bucket.get(row.slug));
        if (!copy) return false;
        await this.bucket.put(row.slug, publicExplainerCopySchema.parse(copy), row.id);
        await this.bucket.delete(row.previousSlug);
      } else {
        const version = await this.read(row.id, row.version);
        if (!version.ok) return false;
        const copy = this.copy(version.value, row.byline);
        if ((await previewDigest(copy)) !== row.digest) return false;
        await this.bucket.put(row.slug, copy, row.id);
      }
    } catch {
      return false;
    }
    this.sqlite.run(
      "UPDATE explainerpublic_links SET pending = 0, previous_slug = NULL, acknowledged_slug = slug, acknowledged_version = version WHERE id = ?",
      row.id,
    );
    return true;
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
