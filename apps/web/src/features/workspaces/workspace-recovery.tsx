import { listCollabDrafts, reviewCollabDraft, type CollabDraftRef } from "@sigo/collab/client";
import { queryKeys } from "@sigo/state/react";
import { tasksCollectionDescriptor } from "@sigo/tasks/client";
import type { WorkspaceMutationRejection } from "@sigo/workspaces/client";
import {
  workspaceRecoveryPath,
  workspaceRecoveryStatusSchema,
  type WorkspaceRecoveryStatus,
  type RecoveryTimeline,
} from "@sigo/workspaces/contract";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createContext, use, type ReactNode } from "react";
import { z } from "zod";

import { Button } from "../../ui/button.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "../../ui/dialog.tsx";
import { useOptionalWorkspaceTasksSession } from "../tasks/index.ts";
import { observeRecovery, useRecoveryFloor } from "../tasks/workspace-recovery-floor.ts";
import { WorkspacesLoading } from "./workspaces-status.tsx";
import { CopyChange, RecoveryChange, type DescriptionPort } from "./workspace-recovery-change.tsx";

interface Props {
  guest?: boolean;
  description?: DescriptionPort | undefined;
  workspaceId: string;
  accountId: string;
  generation: number;
  synced: boolean;
  serviceOrigin: string;
  getToken: () => Promise<string>;
  listChanges: () => Promise<readonly WorkspaceMutationRejection[]>;
  switcher: ReactNode;
  children: ReactNode;
}

const Recovery = createContext<{ scope: Props; status: WorkspaceRecoveryStatus } | null>(null);
const progress = {
  freezing: "Pausing Workspace changes",
  frozen: "Workspace frozen",
  smoke: "Checking restored content",
  open: "Refreshing your Workspace",
};
const local = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZoneName: "short",
});

function Impact({ timeline }: { timeline: RecoveryTimeline | undefined }) {
  if (!timeline) return <p>The affected time range is still unknown. Check again later.</p>;
  return (
    <div className="grid gap-2">
      <p>Changes throughout this period may be missing. Times are local.</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt>Recovery point</dt>
        <dd>{local.format(timeline.pointAt)}</dd>
        <dt>Freeze</dt>
        <dd>{local.format(timeline.frozenAt)}</dd>
      </dl>
      <p className="text-label text-fg-muted">Last update {local.format(timeline.updatedAt)}</p>
    </div>
  );
}

async function readStatus({ workspaceId, serviceOrigin, getToken }: Props, signal: AbortSignal) {
  const response = await fetch(new URL(workspaceRecoveryPath(workspaceId), serviceOrigin), {
    headers: { Authorization: "Bearer " + (await getToken()) },
    cache: "no-store",
    redirect: "error",
    signal,
  });
  if (!response.ok) throw new Error("Check your access and try again.");
  const status = workspaceRecoveryStatusSchema.parse(await response.json());
  signal.throwIfAborted();
  observeRecovery(serviceOrigin, workspaceId, status);
  return status;
}

/** Nothing to read yet and nothing wrong: the shape of the Workspace, without words that flash by. */
function Opening({ switcher }: { switcher: ReactNode }) {
  return (
    <div data-slot="workspaces-view" className="workspaces-view flex-1">
      <header className="flex h-11 items-center pl-3">{switcher}</header>
      <div className="ring-hairline mr-2 mb-2 ml-3 flex min-h-0 flex-1 flex-col overflow-hidden rounded-panel bg-surface-card shadow-rest ring-line-hair">
        <WorkspacesLoading />
      </div>
    </div>
  );
}

export function RecoveryGate({
  active,
  switcher,
  children,
}: {
  active: boolean;
  switcher: ReactNode;
  children: ReactNode;
}) {
  const ctx = useOptionalWorkspaceTasksSession();
  if (!active) return children;
  if (!ctx?.session.getRecoveryGeneration || !ctx.currentAccountId)
    return <Opening switcher={switcher} />;
  const { serviceOrigin, currentAccountId, workspace, session, getAuthToken, syncStatus } = ctx;
  return (
    <WorkspaceRecovery
      key={JSON.stringify([serviceOrigin, currentAccountId, workspace.id])}
      switcher={switcher}
      workspaceId={workspace.id}
      serviceOrigin={serviceOrigin}
      accountId={currentAccountId}
      generation={ctx.session.getRecoveryGeneration()}
      synced={syncStatus === "synced"}
      guest={ctx.role === "guest"}
      getToken={getAuthToken}
      description={
        ctx.canMutate
          ? {
              current(id) {
                const task = session.getCollection(tasksCollectionDescriptor).get(id);
                return task?.deletedAt === null && task.descriptionSource === "markdown"
                  ? task.descriptionMarkdown
                  : undefined;
              },
              async submit(input) {
                if (
                  session.getStatus() !== "synced" ||
                  session.getRecoveryGeneration?.() !== input.recoveryGeneration
                )
                  throw new Error("Reconnect and review this change again.");
                const result = await session.mutateOverHttp(input);
                if (result.mutationId !== input.mutationId)
                  throw new Error("Check the current Task before retrying.");
              },
            }
          : undefined
      }
      listChanges={async () => (await session.listArchivedMutations?.()) ?? []}
    >
      {children}
    </WorkspaceRecovery>
  );
}

export function WorkspaceRecovery(scope: Props) {
  const { serviceOrigin, workspaceId, accountId, generation, children, synced } = scope;
  const floor = useRecoveryFloor(serviceOrigin, workspaceId);
  const query = useQuery<WorkspaceRecoveryStatus>({
    queryKey: queryKeys.service(
      serviceOrigin,
      "workspaces",
      workspaceId,
      "recovery",
      accountId,
      String(floor),
    ),
    gcTime: 0,
    retry: false,
    refetchInterval: 60_000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: "always",
    queryFn: ({ signal }) => readStatus(scope, signal),
  });
  const status = query.data;
  // A freeze or a restore is rare, so the first check does not hold the page. A freeze this device knows
  // of raised the floor, and the Service refuses changes from an older generation in any case.
  const trusted = !status && floor === 1 && generation === 1;
  const open =
    status?.phase === "open" &&
    (floor === Infinity || generation >= floor) &&
    status.recoveryGeneration === generation &&
    (generation === 1 || synced);
  // One place in the tree for both, or the end of the check would mount the whole Workspace again.
  if (!query.isError && (trusted || open))
    return (
      <Recovery
        value={status && (generation > 1 || status.timeline) ? { scope, status } : null}
      >
        {children}
      </Recovery>
    );
  if (query.isPending && !query.isPaused) return <Opening switcher={scope.switcher} />;
  return (
    <div data-slot="workspaces-view" className="workspaces-view flex-1">
      <header className="flex h-11 items-center pl-3">{scope.switcher}</header>
      <section className="m-auto grid max-w-lg gap-4 p-6 text-body text-fg" role="status">
        <h1 className="text-body-lg font-semibold">
          {query.isError
            ? "Cannot verify Workspace access"
            : status
              ? progress[status.phase]
              : "Checking Workspace access"}
        </h1>
        {!query.isError && status && <Impact timeline={status.timeline} />}
        <p>Local drafts are not submitted. Keep them here until you can review them.</p>
        <p className="text-label text-fg-muted">
          {query.isPaused
            ? "Reconnect to verify access."
            : query.dataUpdatedAt
              ? "Next check by " + local.format(query.dataUpdatedAt + 60_000) + "."
              : "Reconnect to check progress."}
          {status?.timeline &&
            status.phase !== "open" &&
            query.dataUpdatedAt - status.timeline.updatedAt > 30 * 60_000 &&
            " No new update in 30 minutes. Contact your Workspace owner."}
        </p>
        <Button
          className="justify-self-start"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          Check again
        </Button>
      </section>
    </div>
  );
}

export function RecoveryButton() {
  const recovery = use(Recovery);
  if (!recovery) return null;
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="small">Review recovery</Button>
      </DialogTrigger>
      <DialogContent size="xl" className="max-h-[85dvh] overflow-y-auto">
        <DialogTitle>Workspace restored</DialogTitle>
        <DialogDescription>Check the restored content before repeating a change.</DialogDescription>
        <Impact timeline={recovery.status.timeline} />
        <Review scope={recovery.scope} />
      </DialogContent>
    </Dialog>
  );
}

const restored = z.object({ reason: z.literal("workspace_restored") });
function Review({ scope }: { scope: Props }) {
  const { serviceOrigin, workspaceId, accountId, generation } = scope;
  const result = useQuery({
    refetchInterval: 60_000,
    queryKey: queryKeys.service(
      serviceOrigin,
      "workspaces",
      workspaceId,
      "review",
      accountId,
      String(generation),
    ),
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const status = await readStatus(scope, signal);
      if (status.phase !== "open" || status.recoveryGeneration !== generation)
        throw new Error("Workspace changed. Reconnect to review.");
      const [edits, drafts] = await Promise.all([
        scope.listChanges(),
        listCollabDrafts(workspaceId),
      ]);
      return { edits: edits.filter((edit) => restored.safeParse(edit.data).success), drafts };
    },
  });
  if (result.isError)
    return <p role="alert">Could not verify access. Reconnect and reopen this review.</p>;
  if (!result.data) return <p role="status">Checking saved changes...</p>;
  const { edits, drafts } = result.data;
  return (
    <div className="grid min-w-0 gap-3">
      <h2 className="font-semibold">Saved on this device</h2>
      {!edits.length && !drafts.length && <p>No local changes found. Check other devices too.</p>}
      {drafts.map((draft) => (
        <Draft key={JSON.stringify(draft)} draft={draft} scope={scope} />
      ))}
      {edits.map((edit) => (
        <RecoveryChange
          edit={edit}
          key={edit.mutationId}
          generation={generation}
          description={scope.description}
        />
      ))}
    </div>
  );
}

function Draft({ draft, scope }: { draft: CollabDraftRef; scope: Props }) {
  const { workspaceId, serviceOrigin, getToken } = scope;
  const { roomId, sourceGeneration } = draft;
  const compare = useMutation({
    retry: false,
    gcTime: 0,
    mutationFn: async () => {
      const review = await reviewCollabDraft(
        { workspaceId, roomId, serviceOrigin, getToken },
        sourceGeneration,
      );
      if (!review) throw new Error("Draft unavailable. Check your access.");
      const { local: before, current, proposed, changes } = review;
      return { before, current, proposed, changes, submit: () => review.reapply() };
    },
  });
  const apply = useMutation({
    retry: false,
    gcTime: 0,
    mutationFn: async (submit: () => Promise<void>) => submit(),
  });
  const data = compare.data;
  if (apply.isSuccess)
    return <p role="status">Confirmed - your changes were submitted for {roomId}.</p>;
  if (apply.isError)
    return (
      <p role="alert">
        Unknown outcome. Check the current version before reviewing this draft again.
      </p>
    );
  if (!data)
    return (
      <div>
        <Button size="small" disabled={compare.isPending} onClick={() => compare.mutate()}>
          Compare draft - {roomId} (version {sourceGeneration})
        </Button>
        {compare.isError && (
          <p role="alert">Could not compare this draft. Check access and try again.</p>
        )}
      </div>
    );
  const different =
    data.current.title !== data.proposed.title || data.current.markdown !== data.proposed.markdown;
  return (
    <section className="grid min-w-0 gap-2 rounded-panel border border-line p-3">
      <h3 className="font-semibold wrap-anywhere">{roomId}</h3>
      <p>
        {different
          ? "Missing from the restored version - check the proposed changes below."
          : "No differences to apply."}
      </p>
      {data.changes.conflictBlocks > 0 && (
        <p>Both versions changed the same text. Check for duplicates before applying.</p>
      )}
      {(
        [
          ["Restored version", data.current],
          ["Local draft - not submitted", data.before],
          ["After reapplying", data.proposed],
        ] as const
      ).map(([name, body]) => (
        <div className="min-w-0" key={name}>
          <h4 className="text-label font-semibold text-fg-muted">{name}</h4>
          <p className="wrap-anywhere whitespace-pre-wrap">
            {body.title}
            {"\n"}
            {body.markdown}
          </p>
        </div>
      ))}
      <CopyChange text={data.before.title + "\n" + data.before.markdown} />
      {different && !scope.guest && (
        <Button
          className="justify-self-start"
          disabled={apply.isPending}
          onClick={() => apply.mutate(data.submit)}
        >
          Reapply these changes
        </Button>
      )}
    </section>
  );
}
