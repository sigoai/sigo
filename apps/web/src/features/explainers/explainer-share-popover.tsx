import { useWorkspaces } from "@sigo/workspaces/headless";
import { Building2, Copy, Globe2, LockKeyhole } from "lucide-react";
import { useRef, useState } from "react";

import { Button, Popover, PopoverContent, PopoverTrigger, Switch, toast } from "../../ui/index.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useWorkspacesApi } from "../workspaces/workspaces-api.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";
import { workspaceExplainerHref } from "./explainer-links.ts";
import { ExplainerPublicLinkRow, ExplainerPublicReview } from "./explainer-public-link.tsx";
import { useExplainerPublicLink } from "./use-explainer-public-link.ts";
import { useExplainerShare, useShareProjects } from "./use-explainer-sharing.ts";

export function ExplainerSharePopover({
  id,
  access,
  iconOnly = false,
}: {
  id: string;
  access: ReturnType<typeof useExplainerAccess>;
  iconOnly?: boolean;
}) {
  const api = useWorkspacesApi();
  return api ? <SharePanel api={api} id={id} access={access} iconOnly={iconOnly} /> : null;
}

function SharePanel({
  id,
  iconOnly,
  access,
  api,
}: {
  id: string;
  access: ReturnType<typeof useExplainerAccess>;
  api: NonNullable<ReturnType<typeof useWorkspacesApi>>;
  iconOnly: boolean;
}) {
  const workspaces = useWorkspaces(api);
  const publicLink = useExplainerPublicLink(access, id);
  const { sharing, update } = useExplainerShare(access, id);
  const [open, setOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const shareTrigger = useRef<HTMLButtonElement>(null);
  const [choice, setChoice] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [addingProject, setAddingProject] = useState(false);
  const desktop = useDesktopBridge();
  const share = sharing.data;
  const eligible = (workspaces.data ?? []).filter(({ role }) => role !== "guest");
  const workspace = (workspaces.data ?? []).find(({ id }) => id === share?.workspaceId);
  const audience = share ? (workspace?.name ?? "Workspace") : "Only you";
  const publicVersion = publicLink.status.data?.link?.version;
  const visibleAudience =
    publicVersion === undefined
      ? audience
      : share
        ? `${audience}, public v${publicVersion}`
        : `Public v${publicVersion}`;
  const projects = useShareProjects(access, id, addingProject ? share?.workspaceId : undefined);
  const validChoice = eligible.some(({ id }) => id === choice);

  async function copyLink() {
    if (!share) return;
    try {
      await (desktop?.clipboard ?? navigator.clipboard).writeText(
        workspaceExplainerHref(share.workspaceId, share.entryId, access.origin),
      );
      toast.success("Link copied");
    } catch {
      toast.error("Could not copy link");
    }
  }

  function openReview() {
    publicLink.change.reset();
    publicLink.review.mutate(false);
    setOpen(false);
    setReviewOpen(true);
  }

  const panel = (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setConfirm(false);
          setAddingProject(false);
          update.reset();
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          ref={shareTrigger}
          type="button"
          size="small"
          variant={iconOnly ? "ghost" : "secondary"}
          iconOnly={iconOnly}
          aria-label={iconOnly ? `Visible to ${visibleAudience}. Share` : undefined}
          className="shrink-0 rounded-capsule"
        >
          {publicVersion !== undefined ? (
            <Globe2 aria-hidden="true" />
          ) : share ? (
            <Building2 aria-hidden="true" />
          ) : (
            <LockKeyhole aria-hidden="true" />
          )}
          {!iconOnly && (
            <>
              {sharing.isSuccess && <span>{visibleAudience} </span>}
              <span className="rounded-capsule bg-surface-popover px-2 text-body-sm">Share</span>
            </>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="Share" className="w-100 max-w-[calc(100vw-2rem)] p-4">
        <h2 className="m-0 text-body-lg font-semibold">Share</h2>
        {sharing.isPending || workspaces.isPending ? (
          <p role="status">Checking sharing</p>
        ) : sharing.isError || workspaces.isError ? (
          <p role="alert">Could not check sharing.</p>
        ) : (
          <div className="mt-3 grid grid-cols-[minmax(0,1fr)] gap-2">
            <div className="flex items-start gap-2.5">
              <span className="grid size-8 shrink-0 place-content-center rounded-inner bg-fill-regular text-fg-muted">
                <Building2 className="size-4" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="font-medium">{share ? audience : "Workspace"}</div>
                <p className="m-0 text-body-sm text-fg-muted">
                  {share
                    ? "Workspace members can read the latest version."
                    : "Choose a Workspace to share with."}
                </p>
              </div>
              {share && (
                <Switch
                  aria-label={`Share with ${audience}`}
                  checked
                  disabled={update.isPending}
                  onCheckedChange={() => setConfirm(true)}
                />
              )}
            </div>
            {share ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  onClick={() => void copyLink()}
                >
                  <Copy aria-hidden="true" /> Copy link
                </Button>
                <Button
                  type="button"
                  size="small"
                  variant="ghost"
                  onClick={() => setAddingProject(!addingProject)}
                >
                  {share.projectId ? "Change Project…" : "Add to Project…"}
                </Button>
              </div>
            ) : eligible.length > 0 ? (
              <div className="flex items-center justify-between gap-2">
                <select
                  aria-label="Workspace"
                  value={choice}
                  onChange={(event) => setChoice(event.target.value)}
                  className="rounded-inner bg-surface-ground px-2 py-1 text-fg ring-1 ring-line"
                >
                  <option value="">Choose Workspace…</option>
                  {eligible.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
                {validChoice && (
                  <Switch
                    aria-label={`Share with ${eligible.find(({ id }) => id === choice)?.name ?? "Workspace"}`}
                    checked={false}
                    disabled={update.isPending}
                    onCheckedChange={() => update.mutate({ workspaceId: choice, projectId: null })}
                  />
                )}
              </div>
            ) : (
              <p className="m-0 text-body-sm text-fg-muted">
                You can share in Workspaces where you are an Owner or Member.
              </p>
            )}
            {share &&
              addingProject &&
              (projects.isPending ? (
                <p role="status">Loading Project choices</p>
              ) : projects.isError ? (
                <p role="alert">Could not load Project choices.</p>
              ) : (
                <select
                  aria-label="Project"
                  value={share.projectId ?? ""}
                  disabled={update.isPending}
                  className="rounded-inner bg-surface-ground px-2 py-1 text-fg ring-1 ring-line"
                  onChange={(event) =>
                    update.mutate({
                      workspaceId: share.workspaceId,
                      projectId: event.target.value || null,
                    })
                  }
                >
                  <option value="">No Project</option>
                  {projects.data?.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              ))}
            {share && confirm && (
              <div
                role="group"
                aria-label={`Stop sharing with ${audience}`}
                className="grid gap-2 rounded-inner bg-fill-faint p-3"
              >
                <div className="font-medium">Stop sharing with {audience}?</div>
                <p className="m-0 text-body-sm text-fg-muted">
                  Members will lose access. Existing Workspace links will show “No longer shared”.
                </p>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    size="small"
                    variant="secondary"
                    onClick={() => setConfirm(false)}
                  >
                    Keep sharing
                  </Button>
                  <Button
                    type="button"
                    size="small"
                    variant="destructive"
                    disabled={update.isPending}
                    onClick={() => update.mutate(null, { onSuccess: () => setConfirm(false) })}
                  >
                    Stop sharing
                  </Button>
                </div>
              </div>
            )}
            <ExplainerPublicLinkRow
              publicLink={publicLink}
              openReview={openReview}
              audienceName={workspace?.name}
            />
            {update.isError && (
              <p role="alert" className="m-0 text-danger">
                Could not confirm the change. Check the sharing status and try again.
              </p>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );

  return (
    <>
      {panel}
      <ExplainerPublicReview
        publicLink={publicLink}
        open={reviewOpen}
        onClose={() => setReviewOpen(false)}
        returnFocus={() => shareTrigger.current?.focus()}
      />
    </>
  );
}
