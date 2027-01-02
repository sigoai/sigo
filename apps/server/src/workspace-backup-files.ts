import { z } from "zod";

import { mapConcurrent } from "./concurrent.ts";
import {
  append,
  archivedFile,
  PARALLEL_READS,
  retryArchiveIO,
  type ArchiveBindings,
} from "./workspace-file-archive.ts";
import { canonicalFileKey, protectWorkspaceFile } from "./workspace-files.ts";

export interface FileSources extends ArchiveBindings {
  CLOUD_STORAGE: R2Bucket;
  EXPLAINER_CONTENT: R2Bucket;
}
const segment = z.string().regex(/^[\w-]{1,128}$/);
const copy = z.object({
  entry_id: segment,
  desktop: z.int(),
  phone: z.int(),
  legacy_version: z.int().positive().nullable(),
});

// Only signed references to the pinned rows belong to this point. Listing the
// live prefix would mix in later uploads and miss concurrently collected files.
export class FileInventory {
  private readonly versions = new Map<string, number>();
  private readonly copies: z.infer<typeof copy>[] = [];
  private readonly blobs = new Set<string>();
  private readonly required = new Set<string>();
  private readonly attachments = new Set<string>();
  add(id: string, name: string, rows: Record<string, SqlStorageValue>[]) {
    for (const row of rows) {
      if (name === "collab_attachment_entity_refs")
        this.required.add(segment.parse(row.attachment_id));
      if (name === "collab_attachment_refs") {
        const attachment = segment.parse(row.attachment_id);
        const key = "workspaces/" + id + "/attachments/" + attachment;
        if (key !== row.r2_key) throw new Error("Wrong attachment scope");
        this.attachments.add(attachment);
        this.blobs.add(key);
      }
      if (name === "collab_revisions" && row.r2_key !== null) {
        const key = "workspaces/" + id + "/revisions/" + segment.parse(row.id) + ".json";
        if (key !== row.r2_key) throw new Error("Wrong revision scope");
        this.blobs.add(key);
      }
      if (name === "wsx_explainer_copies" && row.removed === 0) this.copies.push(copy.parse(row));
      if (name === "wsx_explainer_entries" && row.payload !== null) {
        const entry = z
          .object({ version: z.int().positive(), copyState: z.string().optional() })
          .parse(JSON.parse(z.string().parse(row.payload)));
        if (entry.copyState === "retained")
          this.versions.set(segment.parse(row.entry_id), entry.version);
      }
    }
  }
  references(id: string) {
    const result: { key: string; legacyVersion?: number }[] = [];
    if ([...this.required].some((key) => !this.attachments.has(key)))
      throw new Error("Missing attachment");
    for (const key of this.blobs) result.push({ key });
    for (const item of this.copies) {
      const version = this.versions.get(item.entry_id);
      if (!version || (item.legacy_version !== null && item.legacy_version !== version))
        throw new Error("Missing Explainer version");
      this.versions.delete(item.entry_id);
      const prefix =
        "workspace-copies/" +
        id +
        "/" +
        item.entry_id +
        "/" +
        (item.legacy_version === null ? "v" + version + "/" : "");
      for (const variant of [
        "body.html",
        ...(item.desktop ? ["desktop.png"] : []),
        ...(item.phone ? ["phone.png"] : []),
      ]) {
        result.push({
          key: prefix + variant,
          ...(item.legacy_version !== null && { legacyVersion: item.legacy_version }),
        });
      }
    }
    if (this.versions.size) throw new Error("Missing Explainer copy");
    return result;
  }
  async protect(env: FileSources, id: string) {
    const archive = {
      environment: env.ENVIRONMENT,
      fetch: (request: Request) => append(request, env),
    };
    return mapConcurrent(this.references(id), PARALLEL_READS, async ({ key, legacyVersion }) => {
      const bucket = key.startsWith("workspace-copies/")
        ? env.EXPLAINER_CONTENT
        : env.CLOUD_STORAGE;
      const ref = await archivedFile(env, canonicalFileKey(key, legacyVersion));
      return ref ?? retryArchiveIO(() => protectWorkspaceFile(bucket, key, archive, legacyVersion));
    });
  }
}
