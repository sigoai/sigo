import type { ExplainerSummary, ExplainerVersion } from "@sigo/explainers/contract";
import { Link } from "@tanstack/react-router";
import { ChevronLeft, CloudOff, Ellipsis, FileText, LockKeyhole } from "lucide-react";
import { useRef, useState } from "react";

import {
  Button,
  buttonVariants,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Popover,
  PopoverAnchor,
  PopoverContent,
  Skeleton,
} from "../../ui/index.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";
import { ExplainerDiscussionContent } from "./explainer-discussion-content.tsx";
import { DiscussionButton } from "./explainer-discussion.tsx";
import { explainerLink } from "./explainer-links.ts";
import { useExplainerBody } from "./use-explainer-body.ts";
import { useExplainerDiscussion } from "./use-explainer-discussion.ts";
import type { useExplainerReplica } from "./use-explainer-replica.ts";

function ReaderActions({ sourceNote }: { sourceNote: string }) {
  const [noteOpen, setNoteOpen] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  return (
    <Popover open={noteOpen} onOpenChange={setNoteOpen}>
      <DropdownMenu modal={false}>
        <PopoverAnchor asChild>
          <DropdownMenuTrigger asChild>
            <Button
              ref={more}
              type="button"
              size="small"
              variant="ghost"
              iconOnly
              className="size-7.5 text-fg-muted"
              aria-label="More actions"
            >
              <Ellipsis aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
        </PopoverAnchor>
        <DropdownMenuContent
          align="end"
          aria-label="Explainer actions"
          className="w-62"
          onCloseAutoFocus={(event) => {
            if (noteOpen) event.preventDefault();
          }}
        >
          <DropdownMenuItem onSelect={() => setNoteOpen(true)}>
            <FileText className="size-4" aria-hidden="true" />
            Source note
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <PopoverContent
        align="end"
        aria-label="Source note"
        className="w-100 max-w-[calc(100vw-2rem)] p-4"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          more.current?.focus();
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="m-0 text-body-lg font-semibold">Source note</h2>
          <span className="flex items-center gap-1.5 text-body-sm text-fg-muted">
            <LockKeyhole className="size-3.25" aria-hidden="true" />
            Only you
          </span>
        </div>
        <p className="mt-2.5 mb-0 max-h-72 overflow-y-auto text-body wrap-anywhere whitespace-pre-wrap">
          {sourceNote}
        </p>
      </PopoverContent>
    </Popover>
  );
}

function OpeningExplainer() {
  return (
    <div
      role="status"
      aria-label="Opening Explainer"
      className="mx-auto mt-16 grid w-[78%] max-w-180 gap-3.5"
    >
      <Skeleton className="h-2.5 w-24 bg-fill-regular motion-reduce:animate-none" />
      <Skeleton className="h-8.5 w-[72%] bg-fill-regular motion-reduce:animate-none" />
      <Skeleton className="mb-2 h-8.5 w-[52%] bg-fill-regular motion-reduce:animate-none" />
      <Skeleton className="h-3.5 bg-fill-regular motion-reduce:animate-none" />
      <Skeleton className="h-3.5 w-[88%] bg-fill-regular motion-reduce:animate-none" />
      <Skeleton className="mt-5 h-65 rounded-panel bg-fill-regular motion-reduce:animate-none" />
    </div>
  );
}

export function ExplainerReader({
  id,
  summary,
  replica,
  access,
}: {
  id: string;
  summary: ExplainerSummary | undefined;
  replica: ReturnType<typeof useExplainerReplica>;
  access: ReturnType<typeof useExplainerAccess>;
}) {
  const query = useExplainerBody(access, id, summary?.version);
  const result = query.data;
  const latest = result?.kind === "loaded" ? result.body : undefined;
  const [selected, setSelected] = useState<ExplainerVersion>();
  if (!selected && latest) setSelected(latest);
  const displayed = selected ?? latest;
  const discussion = useExplainerDiscussion(access, id, displayed);
  const ready = latest && displayed && latest.version > displayed.version ? latest : undefined;
  const offline =
    result?.kind === "offline" ||
    replica?.status === "disconnected" ||
    (result?.kind === "loaded" && result.cached);
  const title = displayed?.title ?? summary?.title ?? "Explainer";
  const version = displayed?.version;
  const loading =
    !displayed && (summary ? query.isFetching || query.isPending : !offline && !replica?.loaded);
  return (
    <section aria-label="Explainer reader" className="flex min-h-0 flex-1 flex-col">
      <header
        data-slot="explainer-reader-bar"
        className="relative flex h-explainer-bar-h shrink-0 items-center gap-1"
      >
        <Link
          {...explainerLink()}
          aria-label="Back to Explainers"
          className={cn(
            buttonVariants({ size: "small", iconOnly: true, variant: "ghost" }),
            "size-7.5 text-fg-muted no-underline",
          )}
        >
          <ChevronLeft aria-hidden="true" />
        </Link>
        <nav
          aria-label="Explainer path"
          className="ms-0.5 flex min-w-0 items-center gap-2 text-body-lg"
        >
          <Link
            {...explainerLink()}
            className="shrink-0 text-fg-muted no-underline hover:underline"
          >
            Explainers
          </Link>
          <span aria-hidden="true" className="text-fg-subtle">
            /
          </span>
          <h1 aria-current="page" className="m-0 min-w-0 truncate text-body-lg font-semibold">
            {title}
          </h1>
        </nav>
        {version && (
          <span className="ms-1 shrink-0 px-2.5 text-body-sm text-fg-muted">v{version}</span>
        )}
        <span className="flex-1" />
        {offline && (
          <span
            role="status"
            className="me-2 flex shrink-0 items-center gap-1.5 text-body-sm text-fg-muted"
          >
            <CloudOff className="size-3.5" aria-hidden="true" />
            Offline
            {displayed && <span className="sr-only"> / Saved on this device</span>}
          </span>
        )}
        {displayed && (
          <>
            <DiscussionButton
              count={discussion.items.length}
              open={discussion.open}
              toggle={discussion.toggle}
            />
            <span className="flex h-7.5 shrink-0 items-center gap-1.5 rounded-capsule bg-fill-regular px-3 text-body text-fg-muted">
              <LockKeyhole className="size-3.5" aria-hidden="true" />
              Only you
            </span>
            <ReaderActions sourceNote={displayed.sourceNote} />
          </>
        )}
      </header>
      <div className="ring-hairline relative flex min-h-0 flex-1 overflow-hidden rounded-panel bg-surface-card shadow-rest ring-line-hair">
        {displayed ? (
          <>
            <ExplainerDiscussionContent displayed={displayed} discussion={discussion} />
            {ready && (
              <div className="absolute start-1/2 top-3 flex h-9 -translate-x-1/2 items-center gap-2.5 rounded-capsule bg-surface-popover ps-3.5 pe-1.5 text-body font-medium text-fg-on-popover shadow-overlay ring-1 ring-line-overlay">
                <span role="status" className="flex items-center gap-2.5 whitespace-nowrap">
                  <span aria-hidden="true" className="size-1.5 rounded-capsule bg-accent" />v
                  {ready.version} is ready
                </span>
                <Button
                  size="small"
                  variant="accent"
                  type="button"
                  onClick={() => setSelected(ready)}
                >
                  Show
                </Button>
              </div>
            )}
          </>
        ) : loading ? (
          <OpeningExplainer />
        ) : (
          <div className="grid flex-1 place-content-center justify-items-center gap-1 p-8 text-center">
            <FileText aria-hidden="true" className="size-6 text-fg-subtle" />
            <h2 className="mt-2 mb-0 text-body-xl font-semibold">
              {offline ? "Not saved on this device" : "This page did not open"}
            </h2>
            <p role="status" className="m-0 mb-3 max-w-[44ch] text-body text-fg-muted">
              {offline
                ? // oxlint-disable-next-line sigo/terminology -- Pages describes Explainer content in Design Decision 0146.
                  "Pages you opened recently can be read offline. This one opens when you are back online."
                : summary
                  ? `Sigo could not load v${summary.version}. Your page is safe.`
                  : "Sigo could not find this Explainer."}
            </p>
            {summary && (
              <Button
                type="button"
                size="small"
                variant="secondary"
                onClick={() => void query.refetch()}
              >
                Try again
              </Button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
