import {
  itemRefKey,
  normalizeQuery,
  ownerKey,
  recentVisits,
  scopeKey,
  type PaletteItem,
  type PaletteMemory,
  type Scope,
} from "@sigo/commands";
import { searchWorkspaceDocuments } from "@sigo/documents/client";
import {
  DOCUMENT_SEARCH_PREFERRED_LIMIT,
  compareDocumentHits,
  documentSearchPaletteItems,
  isDocumentSearchQuery,
  tokenizeDocumentSearchText,
  type DocumentSearchHit,
} from "@sigo/documents/contract";
import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useAccountTransport } from "../account/account-transport.ts";
import { useCachedWorkspaceList } from "../workspaces/workspaces-api.ts";
import {
  ensureDocumentSearchIndexHydrated,
  searchLocalDocumentIndexes,
  useDocumentSearchIndexVersion,
} from "./document-search-registry.ts";

// Command palette Document full-text search source (ADR-0069, SIGO-797).
// Combines instant local MiniSearch results (all synced Document titles + locally cached bodies,
// available offline) with account-wide remote SQLite FTS5 results across Workspaces, deduplicated
// by `(workspaceId, documentId)` and ranked by relevance tier with match snippet excerpts.

/** Quiet time after the last keystroke before sending a remote FTS5 Document search request. */
export const DOCUMENT_SEARCH_DEBOUNCE_MS = 80;

const NO_ITEMS: readonly PaletteItem[] = [];
const NO_KEYS: ReadonlySet<string> = new Set();
const WORKSPACE_OWNER_PREFIX = ownerKey({ kind: "workspace", workspaceId: "" });

export interface DocumentSearchSourceInput {
  readonly open: boolean;
  readonly query: string;
  readonly scope: Scope | undefined;
  readonly accountId: string | undefined;
  readonly memory: PaletteMemory | undefined;
}

export interface DocumentSearchSource {
  readonly items: readonly PaletteItem[];
  /** Workspaces vouched for by remote search hits while the Workspace list is uncached. */
  readonly workspaceIds: readonly string[];
  /** Serialized ItemRef keys present in `items`, used to supersede bare title-only local entries. */
  readonly matchedKeys: ReadonlySet<string>;
}

function useDebounced(value: string, delayMs: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}

/** Whether the palette's current Scope can list Documents: root, or the Documents Scope. */
function scopeListsDocuments(scope: Scope | undefined): boolean {
  return !scope || (scope.kind === "items" && scope.itemKind === "document");
}

function recentWorkspaceIds(memory: PaletteMemory | undefined, workspaceIds: readonly string[]) {
  if (!memory) return [];
  const members = new Set(workspaceIds);
  const ids = recentVisits(memory, {
    isOwnerAuthorized: (owner) =>
      owner.startsWith(WORKSPACE_OWNER_PREFIX) &&
      members.has(owner.slice(WORKSPACE_OWNER_PREFIX.length)),
  }).map(({ owner }) => owner.slice(WORKSPACE_OWNER_PREFIX.length));
  return [...new Set(ids)].slice(0, DOCUMENT_SEARCH_PREFERRED_LIMIT);
}

function mergeDocumentHits(
  localHits: readonly DocumentSearchHit[],
  remoteHits: readonly DocumentSearchHit[],
): DocumentSearchHit[] {
  if (localHits.length === 0) return [...remoteHits];
  if (remoteHits.length === 0) return [...localHits];

  const merged = new Map<string, DocumentSearchHit>();
  for (const hit of localHits) {
    merged.set(`${hit.workspaceId}:${hit.documentId}`, hit);
  }
  for (const hit of remoteHits) {
    const key = `${hit.workspaceId}:${hit.documentId}`;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, hit);
      continue;
    }
    const matchedIn =
      existing.matchedIn === "title" || hit.matchedIn === "title" ? "title" : "body";
    const snippet = hit.snippet ?? existing.snippet;
    const parentTitle = hit.parentTitle ?? existing.parentTitle;
    const title = hit.title.trim().length > 0 ? hit.title : existing.title;
    const score = Math.max(existing.score, hit.score);
    merged.set(key, {
      ...hit,
      title,
      parentTitle,
      snippet,
      matchedIn,
      score,
    });
  }
  return [...merged.values()].toSorted(
    (a, b) =>
      compareDocumentHits(a, b) ||
      (a.workspaceId < b.workspaceId ? -1 : a.workspaceId > b.workspaceId ? 1 : 0),
  );
}

export function useDocumentSearchSource(input: DocumentSearchSourceInput): DocumentSearchSource {
  const transport = useAccountTransport();
  const workspaces = useCachedWorkspaceList();
  // Subscribe to local MiniSearch hydration and incremental updates.
  const indexVersion = useDocumentSearchIndexVersion();
  const normalized = normalizeQuery(input.query);
  const settled = useDebounced(input.open ? normalized : "", DOCUMENT_SEARCH_DEBOUNCE_MS);
  const memberIds = workspaces?.map(({ id }) => id).toSorted() ?? [];
  const memberIdsKey = memberIds.join(",");
  const authorization = workspaces ? memberIdsKey : "uncached";
  const scope = scopeKey(input.scope);
  const canList = input.open && scopeListsDocuments(input.scope);

  // Lazily hydrate persisted MiniSearch indexes and cached collab bodies when the palette opens.
  useEffect(() => {
    if (!canList || memberIds.length === 0) return;
    for (const workspaceId of memberIds) {
      void ensureDocumentSearchIndexHydrated(workspaceId);
    }
    // `memberIdsKey` is the stable value-level key for `memberIds`.
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed by joined workspace ids
  }, [canList, memberIdsKey]);

  const isOnline = typeof navigator === "undefined" || navigator.onLine;
  const remoteEnabled =
    canList &&
    isOnline &&
    transport !== undefined &&
    input.accountId !== undefined &&
    isDocumentSearchQuery(settled);

  const search = useQuery({
    queryKey: queryKeys.service(
      transport?.origin ?? "",
      "document-search",
      input.accountId ?? "",
      authorization,
      scope,
      settled,
    ),
    queryFn: ({ signal }) => {
      if (!transport) throw new Error("Signed out");
      return searchWorkspaceDocuments({
        origin: transport.origin,
        fetch: transport.fetch,
        query: settled,
        preferredWorkspaceIds: recentWorkspaceIds(input.memory, memberIds),
        signal,
      });
    },
    enabled: remoteEnabled,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const hasLocalQuery = canList && tokenizeDocumentSearchText(normalized).length > 0;
  // Re-read local MiniSearch whenever query, workspace membership, or `indexVersion` changes.
  const localHits =
    hasLocalQuery && indexVersion >= 0 ? searchLocalDocumentIndexes(memberIds, normalized) : [];
  const remoteHits = remoteEnabled && settled === normalized ? (search.data?.hits ?? []) : [];

  const merged = mergeDocumentHits(localHits, remoteHits);
  if (merged.length === 0) {
    return { items: NO_ITEMS, workspaceIds: [], matchedKeys: NO_KEYS };
  }

  const names = new Map(workspaces?.map(({ id, name }) => [id, name]));
  const items = documentSearchPaletteItems(merged, (workspaceId) => names.get(workspaceId));
  return {
    items,
    workspaceIds: [...new Set(remoteHits.map(({ workspaceId }) => workspaceId))],
    matchedKeys: new Set(items.map(({ ref }) => itemRefKey(ref))),
  };
}
