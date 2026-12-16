import type { PaletteItem } from "@sigo/commands";

import type { WorkspaceDocumentListItem } from "./document-contract.ts";
import type { DocumentSearchHit } from "./document-search.ts";

// Document Palette items (ADR-0065, ADR-0069): pure projections of the open Workspace's local replica
// and cross-Workspace / offline Document full-text search hits.

/** Primary Command of a Document Palette item: open the Document in its Workspace. */
export const OPEN_DOCUMENT_COMMAND = "open-document";

/** Document titles of one Workspace; a nested Document's subtitle names its parent (`Payments · Runbooks`). */
export function documentPaletteItems(snapshot: {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly documents: readonly Pick<
    WorkspaceDocumentListItem,
    "id" | "title" | "parentId" | "deletedAt"
  >[];
}): PaletteItem[] {
  const { workspaceId, workspaceName } = snapshot;
  const active = snapshot.documents.filter((document) => document.deletedAt === null);
  const titles = new Map(active.map(({ id, title }) => [id, title.trim()]));
  return active.flatMap((document) => {
    const title = document.title.trim();
    if (!title) return [];
    const parent = document.parentId ? titles.get(document.parentId) : undefined;
    return [
      {
        ref: { kind: "document", workspaceId, documentId: document.id },
        title,
        subtitle: parent ? `${workspaceName} · ${parent}` : workspaceName,
        searchTerms: [],
        primaryCommand: OPEN_DOCUMENT_COMMAND,
        enterable: false,
      } satisfies PaletteItem,
    ];
  });
}

/**
 * Projects full-text Document search hits (from server FTS5 or client MiniSearch) into Command
 * palette items with clean snippet subtitles and fallback relevance tiers.
 */
export function documentSearchPaletteItems(
  hits: readonly DocumentSearchHit[],
  workspaceName: (workspaceId: string) => string | undefined,
): PaletteItem[] {
  return hits.map((hit) => {
    const workspace = workspaceName(hit.workspaceId);
    const title = hit.title.trim() || "Untitled";
    const detail = hit.snippet ?? hit.parentTitle?.trim() ?? undefined;
    const subtitle = [workspace, detail]
      .filter((part): part is string => Boolean(part))
      .join(" · ");
    return {
      ref: { kind: "document", workspaceId: hit.workspaceId, documentId: hit.documentId },
      title,
      ...(subtitle && { subtitle }),
      searchTerms: [],
      fallbackMatch: {
        tier: hit.matchedIn === "title" ? "word-initial" : "fuzzy",
        score: hit.score,
      },
      primaryCommand: OPEN_DOCUMENT_COMMAND,
      enterable: false,
    } satisfies PaletteItem;
  });
}
