import {
  EXPLAINER_SEARCH_PATH,
  EXPLAINERS_PATH,
  sharedExplainersPath,
  explainerSearchResultSchema,
  explainerThumbnailSchema,
  type ExplainerSearchHit,
  type ExplainerSummary,
} from "@sigo/explainers/contract";
import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "../../ui/index.ts";
import { canUseWebLease } from "../security/access-scopes.ts";
import { useLinkedWorkspaces } from "../workspaces/use-known-workspaces.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";
import { explainerShortDate } from "./explainer-deletion.tsx";
import { explainerMatchLink } from "./explainer-links.ts";

export type ExplainerAccess = ReturnType<typeof useExplainerAccess>;
const NO_HITS: readonly ExplainerSearchHit[] = [];

export function useExplainerSearch(access: ExplainerAccess, input: string, revision?: unknown) {
  const [settled, setSettled] = useState("");
  const query = input.trim().slice(0, 240);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(query), 140);
    return () => clearTimeout(timer);
  }, [query]);

  const search = useQuery<ExplainerSearchHit[]>({
    queryKey: queryKeys.service(
      access.origin ?? "",
      "explainer-search",
      access.accountId,
      settled,
      revision,
    ),
    enabled: Boolean(access.enabled && query && query === settled && access.transport),
    gcTime: 0,
    refetchInterval: (query) => (query.state.data?.some((hit) => hit.workspaceId) ? 5_000 : false),
    retry: false,
    queryFn: async ({ signal }) => {
      const { transport, lease } = access;
      if (!transport || !lease || !canUseWebLease(lease)) throw new Error("Search is unavailable");
      const url = new URL(EXPLAINER_SEARCH_PATH, transport.origin);
      url.searchParams.set("q", settled);
      const response = await transport.fetch(new Request(url, { signal }));
      if (!response.ok || signal.aborted || !canUseWebLease(lease))
        throw new Error("Search is unavailable");
      return explainerSearchResultSchema.parse(await response.json()).hits;
    },
  });
  return {
    hits:
      access.enabled && query === settled && !search.isError ? (search.data ?? NO_HITS) : NO_HITS,
    pending: query !== settled || search.isFetching,
    error: query === settled && search.isError,
  };
}

export function ExplainerThumbnail({
  item,
  access,
  compact = false,
  ready = false,
  workspaceId,
}: {
  item: Pick<ExplainerSummary, "id" | "title" | "version" | "thumbnail">;
  workspaceId?: string | undefined;
  access: ExplainerAccess;
  compact?: boolean;
  ready?: boolean;
}) {
  const target = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = target.current;
    if (!element || !item.thumbnail) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      setVisible(true);
      observer.disconnect();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [item.thumbnail]);

  const thumbnail = useQuery({
    queryKey: queryKeys.service(
      access.origin ?? "",
      "explainer-thumbnail",
      access.accountId,
      item.id,
      item.version,
      workspaceId,
    ),
    enabled: Boolean(visible && access.enabled && item.thumbnail && access.transport),
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
    queryFn: async ({ signal }) => {
      const { transport, lease } = access;
      if (!transport || !lease || !canUseWebLease(lease)) return null;
      const path = workspaceId
        ? `${sharedExplainersPath(workspaceId, item.id)}?version=${item.version}&thumbnail=desktop`
        : `${EXPLAINERS_PATH}/${item.id}/versions/${item.version}/thumbnail`;
      const response = await transport.fetch(
        new Request(new URL(path, transport.origin), { signal }),
      );
      if (!response.ok || signal.aborted || !canUseWebLease(lease)) return null;
      return explainerThumbnailSchema.parse(await response.json()).png;
    },
  });
  const png = access.enabled && item.thumbnail ? thumbnail.data : null;
  return (
    <span
      ref={target}
      aria-hidden="true"
      className={cn(
        "relative flex items-end overflow-hidden ring-1 ring-line",
        compact
          ? "h-11.5 w-19 shrink-0 rounded-inner bg-surface-ground p-1.5 text-label font-semibold"
          : cn(
              ready ? "h-full p-3" : "h-explainer-preview-h p-page-x",
              "rounded-card bg-fill-faint group-hover:ring-line-focus",
            ),
      )}
    >
      {png ? (
        <img
          alt=""
          src={`data:image/png;base64,${png}`}
          className="absolute inset-0 size-full object-cover object-top"
        />
      ) : (
        <span
          className={
            compact
              ? "truncate"
              : "line-clamp-4 text-display-sm leading-7.5 font-semibold tracking-tight text-balance wrap-anywhere"
          }
        >
          {item.title}
        </span>
      )}
    </span>
  );
}

export function ExplainerSearchField({
  value,
  onChange,
}: {
  value: string;
  onChange: (text: string) => void;
}) {
  return (
    <div
      role="search"
      className="flex h-7.5 w-54 min-w-0 items-center gap-2 rounded-capsule bg-fill-regular px-3 text-fg-subtle focus-within:bg-surface-card focus-within:ring-2 focus-within:ring-line-focus"
    >
      <Search aria-hidden="true" className="size-3.5 shrink-0" />
      <input
        aria-label="Search titles and text"
        type="text"
        maxLength={240}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        placeholder="Search titles and text"
        className="min-w-0 flex-1 bg-transparent text-body text-fg outline-none placeholder:text-fg-subtle"
      />
      {value && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => onChange("")}
          className="rounded-capsule p-0.5 hover:text-fg"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      )}
    </div>
  );
}

export function ExplainerSearchResults({
  search,
  access,
  items,
}: {
  search: ReturnType<typeof useExplainerSearch>;
  access: ExplainerAccess;
  items: readonly ExplainerSummary[];
}) {
  const { list: workspaces } = useLinkedWorkspaces();
  if (search.hits.length === 0) {
    const status = search.error
      ? "Search is unavailable"
      : search.pending
        ? "Searching Explainers"
        : "No matching Explainers";
    return (
      <p role="status" className="text-body text-fg-muted">
        {status}
      </p>
    );
  }
  return (
    <ul aria-label="Search results" className="m-0 list-none p-0">
      {search.hits.map((hit) => {
        const link = explainerMatchLink(
          hit,
          access,
          workspaces?.find((item) => item.id === hit.workspaceId)?.address,
        );
        if (!link) return null;
        const item = items.find(
          (candidate) => candidate.id === hit.id && candidate.version === hit.version,
        );
        const excerpt = (
          <>
            {hit.before}
            <mark className="rounded-inner bg-accent-dim font-semibold text-fg">{hit.match}</mark>
            {hit.after}
          </>
        );
        return (
          <li key={hit.id}>
            <Link
              {...link}
              className="flex min-h-15 items-center gap-4 rounded-row px-3 text-fg no-underline hover:bg-fill-hover"
            >
              <ExplainerThumbnail
                item={item ?? hit}
                workspaceId={hit.workspaceId}
                access={access}
                compact
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-body-lg font-medium">
                  {hit.matchedIn === "title" ? excerpt : hit.title}
                </div>
                {hit.matchedIn === "body" && (
                  <div className="truncate text-body text-fg-muted">{excerpt}</div>
                )}
              </div>
              <time
                dateTime={new Date(hit.updatedAt).toISOString()}
                className="shrink-0 text-label text-fg-muted"
              >
                {explainerShortDate(hit.updatedAt)}
              </time>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
