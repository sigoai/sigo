import { EXPLAINER_RETENTION_MS, type ExplainerSummary } from "@sigo/explainers/contract";
import { Link } from "@tanstack/react-router";
import { Building2, ChevronLeft, ChevronRight, CloudOff, Copy, LockKeyhole } from "lucide-react";
import { useEffect, useState } from "react";

import {
  Button,
  buttonVariants,
  cn,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  toast,
} from "../../ui/index.ts";
import {
  ExplainerCardMenu,
  ExplainerListMenu,
  RecentlyDeletedExplainers,
} from "./explainer-deletion.tsx";
import {
  ExplainerSearchField,
  ExplainerSearchResults,
  ExplainerThumbnail,
  useExplainerSearch,
  type ExplainerAccess,
} from "./explainer-discovery.tsx";
import { closeExplainerLink, explainerLink } from "./explainer-links.ts";
import type { useExplainerReplica } from "./use-explainer-replica.ts";
import { useExplainerShareAudiences } from "./use-explainer-sharing.ts";
import { WorkspaceExplainerList } from "./workspace-explainer-list.tsx";

const LIST_PANEL_CLASS =
  "ring-hairline @container m-0 min-h-0 max-w-none flex-1 overflow-y-auto rounded-panel bg-surface-card px-4 py-section-gap shadow-rest ring-line-hair sm:px-explainer-grid-inset";
const EMPTY_ROWS: readonly ExplainerSummary[] = [];
const EXAMPLE_PROMPT = "Explain how sign-in works in this repo";

function UpdatedDate({ timestamp }: { timestamp: number }) {
  const date = new Date(timestamp);
  return (
    <time dateTime={date.toISOString()} className="text-body-sm text-fg-muted">
      {date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}
    </time>
  );
}

type ExplainerItems = {
  items: readonly ExplainerSummary[];
  access: ExplainerAccess;
  onDelete: ((item: ExplainerSummary) => void) | undefined;
};

function ExplainerCards({
  items,
  onDelete,
  access,
  audiences,
  needsYouIds,
}: ExplainerItems & {
  audiences: ReadonlyMap<string, string> | undefined;
  needsYouIds: ReadonlySet<string>;
}) {
  return (
    <ul
      aria-label="Mine"
      className="m-0 grid list-none grid-cols-1 gap-x-section-gap gap-y-explainer-grid-row-gap p-0 @min-[36rem]:grid-cols-2 @min-[55rem]:grid-cols-3"
    >
      {items.map((item) => (
        <li key={item.id} className="relative min-w-0">
          <Link
            {...explainerLink(item.id)}
            className="group block rounded-card text-fg no-underline focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
          >
            <ExplainerThumbnail item={item} access={access} />
            <span className="block truncate px-0.5 pt-3 text-body-lg font-semibold">
              {item.title}
            </span>
            <span className="mt-0.5 flex items-center justify-between gap-2 px-0.5">
              <span className="flex items-center gap-2">
                <UpdatedDate timestamp={item.updatedAt} />
                {needsYouIds.has(item.id) && (
                  <span className="inline-flex items-center gap-1 text-body-sm font-medium text-status-attention">
                    <span
                      aria-hidden="true"
                      className="size-1.5 rounded-capsule bg-status-attention"
                    />
                    Needs you
                  </span>
                )}
              </span>
              {audiences && (
                <span className="flex items-center gap-1.5 text-body-sm text-fg-muted">
                  {audiences.has(item.id) ? (
                    <Building2 className="size-3.5" aria-hidden="true" />
                  ) : (
                    <LockKeyhole className="size-3.5" aria-hidden="true" />
                  )}
                  {audiences.get(item.id) ?? "Only you"}
                </span>
              )}
            </span>
          </Link>
          {onDelete && <ExplainerCardMenu title={item.title} onDelete={() => onDelete(item)} />}
        </li>
      ))}
    </ul>
  );
}

function ExplainerRows({ items, onDelete, access }: ExplainerItems) {
  return (
    <ul aria-label="Older" className="m-0 list-none p-0">
      {items.map((item) => (
        <li key={item.id} className="relative">
          <Link
            {...explainerLink(item.id)}
            className={cn(
              "flex min-h-15 items-center gap-4 rounded-row px-3 text-fg no-underline hover:bg-fill-hover",
              onDelete && "pe-12",
            )}
          >
            <ExplainerThumbnail item={item} access={access} compact />
            <span className="min-w-0 flex-1 truncate text-body-lg font-medium">{item.title}</span>
            <UpdatedDate timestamp={item.updatedAt} />
          </Link>
          {onDelete && <ExplainerCardMenu title={item.title} onDelete={() => onDelete(item)} />}
        </li>
      ))}
    </ul>
  );
}

function EmptyExplainers() {
  const [copied, setCopied] = useState(false);
  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(EXAMPLE_PROMPT);
      setCopied(true);
    } catch {
      toast.error("Could not copy the prompt");
    }
  }

  return (
    <div className="grid min-h-full place-content-center justify-items-center gap-1 text-center">
      <div aria-hidden="true" className="relative mb-5 h-47 w-95 max-w-full">
        <div className="absolute start-0 top-6.5 h-33 w-[55%] -rotate-7 rounded-card bg-surface-ground p-6 ring-1 ring-line">
          <div className="h-2 w-3/4 rounded-inner bg-fill-strong" />
          <div className="mt-5 h-1.5 w-3/4 rounded-inner bg-fill-strong" />
          <div className="mt-2 h-1.5 w-1/2 rounded-inner bg-fill-strong" />
          <div className="mt-2 h-1.5 w-2/3 rounded-inner bg-fill-strong" />
        </div>
        <div className="absolute end-0 top-6.5 h-33 w-[55%] rotate-7 rounded-card bg-surface-ground p-6 ring-1 ring-line">
          <div className="h-2 w-3/4 rounded-inner bg-fill-strong" />
          <div className="mt-5 h-12 rounded-inner bg-fill-regular" />
        </div>
        <div className="absolute start-[23%] top-3.5 h-33 w-[55%] rounded-card bg-surface-ground p-6 text-start shadow-overlay ring-1 ring-line">
          <div className="h-2 w-3/4 rounded-inner bg-fill-strong" />
          <div className="mt-2 h-1.5 w-1/2 rounded-inner bg-fill-strong" />
          <div className="mt-4 flex items-center rounded-inner bg-fill-faint p-3">
            <div className="h-5 w-8 rounded-inner bg-accent-dim" />
            <div className="h-px flex-1 bg-line" />
            <div className="h-5 w-8 rounded-inner bg-accent" />
            <div className="h-px flex-1 bg-line" />
            <div className="h-5 w-8 rounded-inner bg-accent-dim" />
          </div>
        </div>
      </div>
      <h2 className="m-0 text-title font-semibold">Ask an agent to explain something</h2>
      <p className="m-0 max-w-[46ch] text-body text-fg-muted">
        The page it makes is kept here, so you can read it again, ask about it, and send it to
        someone.
      </p>
      <Button
        type="button"
        size="small"
        onClick={() => void copyPrompt()}
        className="mt-3.5 h-auto min-h-7.5 gap-2 font-mono font-normal whitespace-normal"
        aria-label={`Copy prompt: ${EXAMPLE_PROMPT}`}
      >
        {EXAMPLE_PROMPT}
        <Copy className="size-3.5 text-fg-muted" aria-hidden="true" />
      </Button>
      <span role="status" className="sr-only">
        {copied ? "Prompt copied" : ""}
      </span>
    </div>
  );
}

export function ExplainerList({
  replica,
  access,
  standalone,
  onDelete,
  onRestore,
  restoring,
}: {
  replica: ReturnType<typeof useExplainerReplica>;
  access: ExplainerAccess;
  standalone: boolean;
  onDelete: (item: ExplainerSummary) => void;
  onRestore: (item: ExplainerSummary) => void;
  restoring: boolean;
}) {
  const [text, setText] = useState("");
  const search = useExplainerSearch(
    access,
    text,
    replica?.rows.map(({ id, version, deletedAt }) => [id, version, deletedAt]),
  );
  const [audience, setAudience] = useState("mine");
  const shares = useExplainerShareAudiences(access, audience === "mine");
  const audiences = shares.isSuccess
    ? new Map(shares.data.map(({ id, workspaceName }) => [id, workspaceName]))
    : undefined;
  const [olderOpen, setOlderOpen] = useState(false);
  const [showDeleted, setShowDeleted] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const clock = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(clock);
  }, []);
  const cutoff = now - EXPLAINER_RETENTION_MS;
  const all = replica?.rows ?? EMPTY_ROWS;
  const items = all
    .filter(({ deletedAt }) => deletedAt == null)
    .toSorted((a, b) => b.updatedAt - a.updatedAt);
  const recent = items.filter((item) => (item.lastUsedAt ?? item.createdAt) > cutoff);
  const older = items.filter((item) => (item.lastUsedAt ?? item.createdAt) <= cutoff);
  const deleted = all
    .filter(({ deletedAt }) => deletedAt != null && deletedAt > cutoff)
    .toSorted((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));
  const needsYouIds = new Set(
    (replica?.followUpInbox ?? [])
      .filter(({ status }) => status === "needs-you")
      .map(({ explainerId }) => explainerId),
  );
  const offline = replica?.status === "disconnected";
  const deleteAction = offline ? undefined : onDelete;

  return (
    <Tabs value={audience} onValueChange={setAudience} className="min-h-0 flex-1 gap-0">
      <header
        data-slot="explainer-list-bar"
        className="flex h-explainer-bar-h shrink-0 items-center gap-2 ps-2"
      >
        <div className="flex items-center gap-2">
          {standalone && (
            <Link
              {...closeExplainerLink()}
              aria-label="Back to My computers"
              className={cn(
                buttonVariants({ variant: "ghost", size: "small", iconOnly: true }),
                "text-fg-muted no-underline",
              )}
            >
              <ChevronLeft aria-hidden="true" />
            </Link>
          )}
          <h1 className="m-0 me-2 text-body-lg font-semibold">Explainers</h1>
          <TabsList aria-label="Explainer audience" className="h-7.5">
            <TabsTrigger value="mine">Mine</TabsTrigger>
            <TabsTrigger value="shared">Shared with me</TabsTrigger>
          </TabsList>
        </div>
        <div className="flex-1" />
        {offline && (
          <span role="status" className="flex items-center gap-1.5 text-body-sm text-fg-muted">
            <CloudOff className="size-3.5" aria-hidden="true" />
            Offline
          </span>
        )}
        {!showDeleted && <ExplainerSearchField value={text} onChange={setText} />}
        {audience === "mine" && (
          <ExplainerListMenu onRecentlyDeleted={() => setShowDeleted(true)} />
        )}
      </header>
      <TabsContent value="mine" className={LIST_PANEL_CLASS}>
        {showDeleted ? (
          <RecentlyDeletedExplainers
            items={deleted}
            now={now}
            pending={restoring || offline}
            onRestore={onRestore}
            onBack={() => setShowDeleted(false)}
          />
        ) : text.trim() ? (
          <ExplainerSearchResults
            search={{ ...search, hits: search.hits.filter((hit) => !hit.workspaceId) }}
            access={access}
            items={items}
          />
        ) : items.length > 0 ? (
          <>
            {recent.length > 0 && (
              <ExplainerCards
                items={recent}
                access={access}
                onDelete={deleteAction}
                audiences={audiences}
                needsYouIds={needsYouIds}
              />
            )}
            {older.length > 0 && (
              <>
                <button
                  type="button"
                  aria-expanded={olderOpen}
                  onClick={() => setOlderOpen(!olderOpen)}
                  className="mt-7 mb-1.5 flex items-center gap-2 rounded-row text-body font-semibold text-fg-muted hover:text-fg"
                >
                  <ChevronRight
                    className={cn("size-3", olderOpen && "rotate-90")}
                    aria-hidden="true"
                  />
                  Older
                  <span className="text-body-sm font-normal">{older.length}</span>
                </button>
                {olderOpen && (
                  <ExplainerRows items={older} access={access} onDelete={deleteAction} />
                )}
              </>
            )}
          </>
        ) : replica?.loaded ? (
          <EmptyExplainers />
        ) : (
          <p
            role="status"
            className="grid min-h-full place-content-center text-center text-fg-muted"
          >
            {offline ? "Your Explainers are unavailable offline." : "Loading Explainers"}
          </p>
        )}
      </TabsContent>
      <TabsContent value="shared" className={LIST_PANEL_CLASS}>
        {text.trim() ? (
          <ExplainerSearchResults
            search={{ ...search, hits: search.hits.filter((hit) => hit.workspaceId) }}
            access={access}
            items={EMPTY_ROWS}
          />
        ) : (
          <WorkspaceExplainerList access={access} />
        )}
      </TabsContent>
    </Tabs>
  );
}
