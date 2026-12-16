import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import type { ExplainerShare } from "./share-contract.ts";
import { thumbnailKey } from "./store-preview.ts";
import { readExplainerSummary } from "./store-schema.ts";

export interface ExplainerWorkspaceMembership {
  role: "owner" | "member" | "guest" | null;
  generation: number;
  departureName: string | null;
  profileName: string | null;
  ownerId: string;
  deleting: 0 | 1;
  deletedAt: number | null;
}

export interface ExplainerWorkspaceCopy extends ExplainerShare {
  id: string;
  authorName: string;
  title: string;
  version: number;
  updatedAt: number;
  objectKey: string;
  desktopKey?: string | undefined;
  phoneKey?: string | undefined;
}

export interface ExplainerWorkspaceCopyPort {
  membership(
    workspaceId: string,
    shareGeneration: number,
  ): Promise<ExplainerWorkspaceMembership | null>;
  deliver(copy: ExplainerWorkspaceCopy): Promise<void>;
}

const versionObjectsSchema = z.object({
  objectKey: z.string(),
  desktop: z.number().nullable(),
  phone: z.number().nullable(),
});

export function readExplainerWorkspaceCopy(
  tx: SqliteExecutor,
  id: string,
  share: ExplainerShare,
  authorName: string,
): ExplainerWorkspaceCopy | undefined {
  const summary = readExplainerSummary(tx, id);
  if (!summary || summary.deletedAt != null) return;
  const { version, title, updatedAt } = summary;
  const { objectKey, desktop, phone } = versionObjectsSchema.parse(
    tx.get(
      `SELECT v.object_key AS objectKey, p.desktop, p.phone
     FROM explainer_versions v LEFT JOIN explainersearch_versions p USING (id, version)
     WHERE v.id = ? AND v.version = ?`,
      id,
      version,
    ),
  );
  return {
    ...share,
    id,
    title,
    version,
    updatedAt,
    authorName,
    objectKey,
    ...(desktop && { desktopKey: thumbnailKey(objectKey, "desktop") }),
    ...(phone && { phoneKey: thumbnailKey(objectKey, "phone") }),
  };
}
