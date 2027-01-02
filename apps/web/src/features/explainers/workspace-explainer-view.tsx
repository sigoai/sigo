import { type SharedExplainerVersion } from "@sigo/explainers/contract";
import type { Workspace } from "@sigo/workspaces/contract";
import { Link, useLocation } from "@tanstack/react-router";
import { Building2, ChevronLeft } from "lucide-react";
import { useState } from "react";

import { Button, buttonVariants, cn } from "../../ui/index.ts";
import { usePageLocation } from "../shell/use-page-location.ts";
import { useOptionalWorkspaceTasksSession } from "../tasks/workspace-tasks-sync-context.tsx";
import { workspaceExplainersLink } from "../workspaces/workspaces-links.ts";
import { useExplainerAccess } from "./explainer-availability.ts";
import { DiscussionButton } from "./explainer-discussion.tsx";
import { readExplainerMatch } from "./explainer-links.ts";
import { ExplainerSourcePopover, sourceCountLabel } from "./explainer-source-popover.tsx";
import { useExplainerBody } from "./use-explainer-body.ts";
import { useExplainerComments } from "./use-explainer-comments.ts";
import {
  ExplainerCopyPending,
  useLiveExplainerSharing,
  useRemoveSharedExplainer,
  useSharedExplainer,
} from "./use-explainer-sharing.ts";
import { useSharedSourceCount } from "./use-workspace-explainer-source-count.ts";
import { WorkspaceExplainerCopyMenu } from "./workspace-explainer-copy-menu.tsx";
import { WorkspaceExplainerDiscussion } from "./workspace-explainer-discussion.tsx";
import { WorkspaceExplainerList } from "./workspace-explainer-list.tsx";

export function WorkspaceExplainerView({
  workspace,
  entryId,
}: {
  workspace: Workspace;
  entryId: string | undefined;
}) {
  const access = useExplainerAccess();
  const tasksSession = useOptionalWorkspaceTasksSession();
  useLiveExplainerSharing(access, tasksSession?.session, workspace.id, entryId);
  if (!access.enabled)
    return (
      <p role="status" className="p-4">
        {access.pending ? "Loading Explainers" : "Explainers are unavailable"}
      </p>
    );
  return entryId ? (
    <WorkspaceExplainerReader
      key={entryId}
      access={access}
      workspace={workspace}
      entryId={entryId}
    />
  ) : (
    <div className="@container min-h-0 flex-1 overflow-y-auto px-4 py-section-gap sm:px-explainer-grid-inset">
      <WorkspaceExplainerList access={access} workspaceId={workspace.id} />
    </div>
  );
}

function WorkspaceExplainerReader({
  access,
  workspace,
  entryId,
}: {
  access: ReturnType<typeof useExplainerAccess>;
  workspace: Workspace;
  entryId: string;
}) {
  const routeState = useLocation({ select: (location) => location.state });
  const match = readExplainerMatch(routeState, entryId, access);
  const latest = useSharedExplainer(access, workspace.id, entryId);
  const remove = useRemoveSharedExplainer(access, workspace.id, entryId);
  const [confirm, setConfirm] = useState(false);
  const [shown, setShown] = useState<SharedExplainerVersion>();
  const [previousSelection, setPreviousVersion] = useState<number | null>();
  if (previousSelection === undefined && latest.data) {
    setPreviousVersion(match && match.version < latest.data.version ? match.version : null);
  }
  const previousVersion = latest.data?.formerMember ? undefined : (previousSelection ?? undefined);
  const earlier = useSharedExplainer(
    access,
    workspace.id,
    entryId,
    previousVersion,
    previousVersion !== undefined,
  );
  const available =
    latest.isSuccess && latest.fetchStatus !== "paused" && !remove.isSuccess ? latest.data : null;
  const page =
    available &&
    (available.formerMember
      ? available
      : previousVersion
        ? earlier.isSuccess && earlier.data
        : (shown ?? available));
  const sourceCount = useSharedSourceCount(
    access,
    workspace.id,
    entryId,
    page && !page.formerMember ? page.version : undefined,
  );
  const changed = sourceCount.data === undefined ? page && page.sourceChanged : sourceCount.data;
  const [railOpen, setRailOpen] = useState(false);
  const comments = useExplainerComments(
    access,
    page
      ? {
          workspaceId: workspace.id,
          entryId,
          name: workspace.name,
        }
      : undefined,
    page ? page.version : undefined,
  );
  usePageLocation(
    page ? `${page.title} - ${workspace.name}` : `Explainers - ${workspace.name}`,
    page
      ? {
          kind: "workspace",
          workspaceId: workspace.id,
          page: { kind: "sharedExplainer", explainerId: entryId },
        }
      : undefined,
  );
  if (railOpen && !page) setRailOpen(false);
  if (available && !shown) setShown(available);
  if (!available && shown) setShown(undefined);
  return (
    <section aria-label="Explainer reader" className="flex min-h-0 flex-1 flex-col">
      <header
        className={cn(
          "flex min-h-12 shrink-0 flex-wrap items-center gap-2 px-3 py-2",
          page && page.formerMember && "border-b border-line bg-surface-ground",
        )}
      >
        <Link
          {...workspaceExplainersLink(workspace.address)}
          aria-label="Back to Workspace Explainers"
          className={cn(
            buttonVariants({ size: "small", iconOnly: true, variant: "ghost" }),
            "text-fg-muted no-underline",
          )}
        >
          <ChevronLeft aria-hidden="true" />
        </Link>
        {page && (
          <>
            <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5">
              <h1 className="m-0 min-w-0 truncate text-body-lg font-semibold">{page.title}</h1>
              {page.formerMember && (
                <span className="text-label text-fg-muted">
                  by {page.authorName}, former member
                </span>
              )}
            </div>
            {latest.data && latest.data.version > page.version && (
              <Button
                size="small"
                variant="secondary"
                onClick={() => {
                  setShown(latest.data ?? undefined);
                  setPreviousVersion(null);
                }}
              >
                v{latest.data.version} is ready · Show
              </Button>
            )}
            {!page.formerMember && page.version > 1 && (
              <Button
                size="small"
                variant="ghost"
                onClick={() => setPreviousVersion(page.version - 1)}
              >
                View v{page.version - 1}
              </Button>
            )}
            {!page.formerMember && (
              <>
                <span className="text-label text-fg-muted">
                  v{page.version} · By {page.authorName}
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-capsule bg-fill-regular px-2.5 py-1 text-label text-fg-muted">
                  <Building2 className="size-3.5" aria-hidden="true" />
                  {workspace.name}
                </span>
              </>
            )}
            {page.ownerExplainerId ? (
              <WorkspaceOwnerSources
                key={page.version}
                access={access}
                ownerId={page.ownerExplainerId}
                version={page.version}
              />
            ) : typeof changed === "number" ? (
              <span className="text-label text-fg-muted">{sourceCountLabel(changed)}</span>
            ) : null}
            {comments.authorized && (
              <DiscussionButton
                count={comments.items.length}
                open={railOpen}
                toggle={() => setRailOpen(!railOpen)}
                label="comments"
              />
            )}
            {workspace.role === "owner" && page.formerMember && (
              <WorkspaceExplainerCopyMenu
                access={access}
                workspace={workspace}
                page={page}
                onRemove={() => setConfirm(true)}
              />
            )}
            {workspace.role === "owner" && !page.formerMember && (
              <Button type="button" size="small" variant="ghost" onClick={() => setConfirm(true)}>
                Remove sharing
              </Button>
            )}
          </>
        )}
      </header>
      {confirm && page && (
        <div
          role="group"
          aria-label={page.formerMember ? "Remove Workspace copy" : "Remove sharing"}
          className="flex flex-wrap items-center gap-2 bg-fill-faint p-3"
        >
          <span>
            {page.formerMember
              ? `Remove this copy from ${workspace.name}? Members will lose access to the copy.`
              : `Remove this Explainer from ${workspace.name}? Members will lose access. The author keeps the original.`}
          </span>
          <Button type="button" size="small" variant="secondary" onClick={() => setConfirm(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            size="small"
            variant="destructive"
            disabled={remove.isPending}
            onClick={() => remove.mutate(undefined, { onSuccess: () => setConfirm(false) })}
          >
            {page.formerMember ? `Remove from ${workspace.name}` : "Remove sharing"}
          </Button>
          {remove.isError && <p role="alert">Could not remove sharing.</p>}
        </div>
      )}
      {page ? (
        <WorkspaceExplainerDiscussion
          page={page}
          comments={comments}
          workspaceName={workspace.name}
          railOpen={railOpen}
          closeRail={() => setRailOpen(false)}
          searchMatch={match?.version === page.version ? match.text : undefined}
        />
      ) : (
        <div className="grid flex-1 place-content-center justify-items-center gap-2 p-8 text-center">
          {latest.fetchStatus === "paused" ? (
            <p role="status">Shared Explainers are unavailable offline.</p>
          ) : latest.isPending ||
            latest.error instanceof ExplainerCopyPending ||
            (previousVersion && earlier.isPending) ? (
            <p role="status">Opening Explainer</p>
          ) : latest.isError || (previousVersion && earlier.isError) ? (
            <p role="alert">This page did not open.</p>
          ) : available && previousVersion ? (
            <p role="status">This version is unavailable.</p>
          ) : (
            <h1 className="m-0 text-body-xl font-semibold">No longer shared</h1>
          )}
          {available && previousVersion && (
            <Button
              type="button"
              size="small"
              variant="secondary"
              onClick={() => setPreviousVersion(null)}
            >
              Back to latest version
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function WorkspaceOwnerSources({
  access,
  ownerId,
  version,
}: {
  access: ReturnType<typeof useExplainerAccess>;
  ownerId: string;
  version: number;
}) {
  const result = useExplainerBody(access, ownerId, version, true).data;
  return result?.kind === "loaded" ? (
    <ExplainerSourcePopover access={access} version={result.body} offline={result.cached} />
  ) : null;
}
