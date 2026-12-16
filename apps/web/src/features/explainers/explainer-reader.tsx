import {
  EXPLAINER_RETENTION_MS,
  type ExplainerSummary,
  type ExplainerVersion,
} from "@sigo/explainers/contract";
import { useLocation } from "@tanstack/react-router";
import { FileText } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { Button, cn, Skeleton } from "../../ui/index.ts";
import { useOptionalWorkspaceTasksSession } from "../tasks/workspace-tasks-sync-context.tsx";
import { useWorkspacesApi } from "../workspaces/workspaces-api.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";
import { ExplainerComparison } from "./explainer-comparison.tsx";
import { explainerShortDate } from "./explainer-deletion.tsx";
import { ExplainerDiscussionContent } from "./explainer-discussion-content.tsx";
import { DiscussionButton } from "./explainer-discussion.tsx";
import { EarlierExplainerVersion, ExplainerHistory } from "./explainer-history.tsx";
import {
  reportExplainerOpened,
  useExplainerHistory,
  useRestoreExplainerVersion,
} from "./explainer-lifecycle.ts";
import { readExplainerMatch } from "./explainer-links.ts";
import { ExplainerReaderActions } from "./explainer-reader-actions.tsx";
import {
  ReaderTitle,
  ReaderCloseButton,
  ReaderOfflineStatus,
  ReaderPinButton,
  type InsetReaderControls,
} from "./explainer-reader-header.tsx";
import { ExplainerSharePopover } from "./explainer-share-popover.tsx";
import { ExplainerSourcePopover } from "./explainer-source-popover.tsx";
import { useOwnerExplainers } from "./owner-explainers.tsx";
import { useExplainerBody } from "./use-explainer-body.ts";
import { useExplainerComments } from "./use-explainer-comments.ts";
import { useExplainerDiscussion } from "./use-explainer-discussion.ts";
import type { useExplainerReplica } from "./use-explainer-replica.ts";
import {
  useExplainerShare,
  useExplainerShareAudiences,
  useLiveExplainerSharing,
} from "./use-explainer-sharing.ts";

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
  followUpId,
  summary,
  replica,
  access,
  onDelete,
  onRestore,
  restoring,
  inset,
}: {
  id: string;
  followUpId?: string | undefined;
  summary: ExplainerSummary | undefined;
  replica: ReturnType<typeof useExplainerReplica>;
  access: ReturnType<typeof useExplainerAccess>;
  onDelete: (item: ExplainerSummary) => void;
  onRestore: (item: ExplainerSummary) => void;
  restoring: boolean;
  inset?: InsetReaderControls | undefined;
}) {
  const owner = useOwnerExplainers();
  const routeState = useLocation({ select: (location) => location.state });
  const match = readExplainerMatch(routeState, id, access);
  const deleted = summary?.deletedAt != null;
  const [restoredVersion, setRestoredVersion] = useState(0);
  const version = !deleted && summary ? Math.max(summary.version, restoredVersion) : undefined;
  const query = useExplainerBody(access, id, version);
  const result = query.data;
  const latest = result?.kind === "loaded" ? result.body : undefined;
  const [selected, setSelected] = useState<ExplainerVersion>();
  if (!selected && latest) setSelected(latest);
  const [historyMode, setHistoryMode] = useState<"read" | "compare">();
  const [earlierSelection, setEarlierVersion] = useState<number | null>();
  if (earlierSelection === undefined && version !== undefined) {
    setEarlierVersion(match && match.version < version ? match.version : null);
  }
  const earlierVersion = earlierSelection ?? undefined;
  const [compare, setCompare] = useState<ExplainerVersion>();
  const [compareVersion, setCompareVersion] = useState<number>();
  const compareQuery = useExplainerBody(access, id, deleted ? undefined : compareVersion, true);
  const compareBase = compareQuery.data?.kind === "loaded" ? compareQuery.data.body : undefined;
  const history = useExplainerHistory(access, id, version);
  const earlier = useExplainerBody(access, id, deleted ? undefined : earlierVersion, true);
  const earlierBody = earlier.data?.kind === "loaded" ? earlier.data.body : undefined;
  const chosen =
    earlierBody && history.data?.versions.some((item) => item.version === earlierBody.version)
      ? earlierBody
      : undefined;
  if (deleted || result?.kind === "denied") {
    if (selected) setSelected(undefined);
    if (earlierVersion) setEarlierVersion(null);
    if (compare) setCompare(undefined);
    if (compareVersion) setCompareVersion(undefined);
  }
  const displayed =
    !deleted && summary && result?.kind !== "denied" ? (chosen ?? selected ?? latest) : undefined;
  const ready =
    !chosen && latest && displayed && latest.version > displayed.version ? latest : undefined;
  const discussion = useExplainerDiscussion(access, id, displayed, followUpId);
  const { sharing } = useExplainerShare(access, id);
  const audiences = useExplainerShareAudiences(access, Boolean(sharing.data));
  const workspaceName = audiences.data?.find((target) => target.id === id)?.workspaceName;
  const audience =
    sharing.data && workspaceName ? { ...sharing.data, name: workspaceName } : undefined;
  const workspaceApi = useWorkspacesApi();
  const workspaceSession = useOptionalWorkspaceTasksSession()?.session;
  useLiveExplainerSharing(
    access,
    workspaceSession?.workspaceId === audience?.workspaceId ? workspaceSession : undefined,
    audience?.workspaceId,
    audience?.entryId,
    Boolean(workspaceApi && displayed),
  );
  const comments = useExplainerComments(access, audience, displayed?.version);
  const offline =
    result?.kind === "offline" ||
    replica?.status === "disconnected" ||
    (result?.kind === "loaded" && result.cached);
  const title = displayed?.title ?? summary?.title ?? "Explainer";
  const loading =
    !displayed &&
    !deleted &&
    (summary ? query.isFetching || query.isPending : !offline && !replica?.loaded);
  const restoreVersion = useRestoreExplainerVersion(access, id);
  const reportsOpen = Boolean(displayed && !offline && replica?.status === "synced");
  const reportOpen = useEffectEvent(
    () => void reportExplainerOpened(access, id).catch(() => undefined),
  );
  useEffect(() => {
    if (reportsOpen) reportOpen();
  }, [reportsOpen]);

  const displayedVersion = displayed?.version;
  const markRead = useEffectEvent((version: number) => owner?.read(id, version));
  useEffect(() => {
    if (displayedVersion !== undefined) markRead(displayedVersion);
  }, [displayedVersion]);

  function showLatest() {
    setEarlierVersion(null);
    setSelected(latest);
  }
  function restoreEarlier() {
    if (!chosen || !version) return;
    restoreVersion.mutate(
      { version: chosen.version, latestVersion: version },
      {
        onSuccess: ({ version: created }) => {
          setEarlierVersion(null);
          setRestoredVersion(created);
          setSelected(undefined);
        },
      },
    );
  }

  const viewingEarlier = chosen && version && chosen.version < version;
  const comparing = Boolean(displayed && compare && !offline);
  const comparisonBase = compareVersion ? compareBase : displayed;
  return (
    <section aria-label="Explainer reader" className="flex min-h-0 flex-1 flex-col">
      <header
        data-slot="explainer-reader-bar"
        className={cn(
          "relative flex shrink-0 items-center gap-1",
          inset ? "h-page-header-h border-b border-line-hair px-shell-gap" : "h-explainer-bar-h",
        )}
      >
        <ReaderTitle title={title} inset={Boolean(inset)} />
        {displayed &&
          (offline ? (
            <span className="ms-1 shrink-0 px-2.5 text-body-sm text-fg-muted">
              v{displayed.version}
            </span>
          ) : (
            <ExplainerHistory
              displayed={displayed.version}
              history={history.data}
              open={historyMode !== undefined}
              onOpenChange={(open) => setHistoryMode(open ? "read" : undefined)}
              error={history.isError}
              onRetry={() => void history.refetch()}
              onSelect={(selectedVersion) => {
                if (historyMode === "compare" && latest && selectedVersion !== latest.version) {
                  setCompareVersion(selectedVersion);
                  setCompare(latest);
                } else if (selectedVersion === latest?.version) showLatest();
                else setEarlierVersion(selectedVersion);
                setHistoryMode(undefined);
              }}
            />
          ))}
        <span className="flex-1" />
        {offline && <ReaderOfflineStatus saved={Boolean(displayed)} />}
        {displayed && (
          <>
            <ExplainerSourcePopover
              key={displayed.version}
              access={access}
              version={displayed}
              offline={offline}
            />
            <DiscussionButton
              count={discussion.items.length + comments.items.length}
              {...(comments.authorized && { label: "threads" })}
              open={discussion.open}
              toggle={discussion.toggle}
            />
            <ExplainerSharePopover
              id={id}
              access={access}
              iconOnly={Boolean(inset && !inset.pin)}
            />
            {inset?.pin && <ReaderPinButton onPin={inset.pin} />}
            <ExplainerReaderActions
              sourceNote={displayed.sourceNote}
              onDelete={summary && !offline ? () => onDelete(summary) : undefined}
              onCompare={
                !offline && (history.data?.versions.length ?? 0) > 1
                  ? () => setHistoryMode("compare")
                  : undefined
              }
            />
          </>
        )}
        {inset && <ReaderCloseButton inset={inset} />}
      </header>
      <div
        className={cn(
          "relative flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-card",
          !inset && "ring-hairline rounded-panel shadow-rest ring-line-hair",
        )}
      >
        {displayed ? (
          <>
            {comparing && compare && comparisonBase ? (
              <ExplainerComparison
                key={`${comparisonBase.version}:${compare.version}`}
                first={comparisonBase.version < compare.version ? comparisonBase : compare}
                second={comparisonBase.version < compare.version ? compare : comparisonBase}
                onEscape={inset?.close}
                onDone={() => {
                  setCompare(undefined);
                  setCompareVersion(undefined);
                }}
              />
            ) : comparing ? (
              <p role="status" className="m-3 text-body text-fg-muted">
                {compareQuery.isFetching
                  ? "Opening versions"
                  : "Could not open the earlier version."}
                <Button
                  type="button"
                  size="small"
                  onClick={() => {
                    setCompare(undefined);
                    setCompareVersion(undefined);
                  }}
                >
                  Done
                </Button>
              </p>
            ) : (
              viewingEarlier &&
              version &&
              !offline && (
                <EarlierExplainerVersion
                  version={chosen.version}
                  publishedAt={chosen.publishedAt}
                  latest={version}
                  restoring={restoreVersion.isPending}
                  onBack={showLatest}
                  onCompare={() => setCompare(latest)}
                  onRestore={restoreEarlier}
                />
              )
            )}
            <ExplainerDiscussionContent
              displayed={displayed}
              discussion={discussion}
              comments={comments}
              workspaceName={audience?.name}
              onFrameEscape={inset?.close}
              inactive={comparing}
              searchMatch={match?.version === displayed.version ? match.text : undefined}
              openVersion={(requested) => {
                if (requested === latest?.version) showLatest();
                else setEarlierVersion(requested);
              }}
            />
            {earlierVersion !== undefined && !chosen && !comparing && (
              <div
                role="status"
                className="absolute end-3 top-3 rounded-capsule bg-surface-popover px-3 py-1.5 text-body-sm text-fg-on-popover shadow-overlay"
              >
                {earlier.isFetching || !earlier.data
                  ? `Opening v${earlierVersion}`
                  : "Could not open that version."}
                <Button type="button" size="small" onClick={showLatest}>
                  Back
                </Button>
              </div>
            )}
            {ready && !comparing && (
              <div className="absolute start-1/2 top-3 flex h-9 -translate-x-1/2 items-center gap-2.5 rounded-capsule bg-surface-popover ps-3.5 pe-1.5 text-body font-medium text-fg-on-popover shadow-overlay ring-1 ring-line-overlay">
                <span role="status" className="flex items-center gap-2.5 whitespace-nowrap">
                  <span aria-hidden="true" className="size-1.5 rounded-capsule bg-accent" />v
                  {ready.version} is ready
                </span>
                {!offline && (
                  <Button
                    size="small"
                    variant="ghost"
                    type="button"
                    onClick={() => setCompare(ready)}
                  >
                    What changed
                  </Button>
                )}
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
        ) : summary?.deletedAt != null ? (
          <div className="grid flex-1 place-content-center justify-items-center gap-1 p-8 text-center">
            <FileText aria-hidden="true" className="size-6 text-fg-subtle" />
            <h2 className="mt-2 mb-0 text-body-xl font-semibold">This Explainer was deleted</h2>
            <p className="m-0 mb-3 text-body text-fg-muted">
              You can restore it until{" "}
              {explainerShortDate(summary.deletedAt + EXPLAINER_RETENTION_MS)}.
            </p>
            <Button
              type="button"
              size="small"
              loading={restoring}
              disabled={offline}
              onClick={() => onRestore(summary)}
            >
              Restore
            </Button>
          </div>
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
