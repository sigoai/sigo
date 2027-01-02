import { SyncUpgradeRequiredError } from "@sigo/sync-client";
import {
  mutateDecisionOptimistically,
  projectDecisionsCollectionDescriptor,
} from "@sigo/workspaces/client";
import type { WorkspaceMutationRejection, WorkspaceSyncSession } from "@sigo/workspaces/client";
import {
  ADD_DECISION_MUTATION,
  UPDATE_DECISION_MUTATION,
  TAKE_BACK_DECISION_MUTATION,
  RESTORE_DECISION_MUTATION,
  decisionInputSchema,
  type ProjectDecision,
} from "@sigo/workspaces/contract";
import { useWorkspaceSyncCollection } from "@sigo/workspaces/headless";
import { MoreHorizontal, Pencil, Plus, Undo2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../../ui/index.ts";
import { formatTaskDetailDate } from "../../tasks/task-detail-helpers.ts";
import type { ProjectDetailSlotProps } from "./project-detail-slot-props.ts";
import { ProjectDraft } from "./project-text-field.tsx";

type Refused = { mutationId: string; id: string; text: string; reason: string };

function useRefusedDecisions(session: WorkspaceSyncSession, projectId: string) {
  const [refused, setRefused] = useState<Refused[]>([]);
  useEffect(() => {
    let active = true;
    function remember(rejection: WorkspaceMutationRejection) {
      if (
        !active ||
        (rejection.type !== ADD_DECISION_MUTATION && rejection.type !== UPDATE_DECISION_MUTATION)
      )
        return;
      const input = decisionInputSchema.safeParse(rejection.payload);
      if (!input.success || input.data.projectId !== projectId) return;
      const { id, text } = input.data;
      const { mutationId, reason } = rejection;
      setRefused((previous) =>
        previous.some((item) => item.mutationId === mutationId)
          ? previous
          : [...previous, { mutationId, id, text, reason }],
      );
    }
    const stop = session.onMutationRejected(remember);
    void session.localReady
      .then(async () => {
        for (const rejection of (await session.listArchivedMutations?.()) ?? [])
          remember(rejection);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      stop();
    };
  }, [session, projectId]);

  function discard(mutationId: string) {
    setRefused((previous) => previous.filter((item) => item.mutationId !== mutationId));
    void session.discardArchivedMutation?.(mutationId).catch(() => undefined);
  }
  return { refused, discard };
}

type Draft = { id: string | null; text: string; refusedId?: string };

export function ProjectDecisions({ project, workspaceContext }: ProjectDetailSlotProps) {
  const { canMutate, session, currentAccountId, members, recordWorkspaceUndo, showInfoToast } =
    workspaceContext;
  const { items } = useWorkspaceSyncCollection(session, projectDecisionsCollectionDescriptor);
  const decisions = items
    .filter((row) => row.projectId === project.id && row.takenBackAt === null)
    .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
  const [draft, setDraft] = useState<Draft | null>(null);
  const { refused, discard } = useRefusedDecisions(session, project.id);
  const [saving, setSaving] = useState(false);
  const submitting = useRef<Draft | null>(null);
  const unavailable = useRef<HTMLButtonElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const canWrite = canMutate && currentAccountId !== null;
  const canEdit = (row: ProjectDecision) =>
    canWrite &&
    (currentAccountId === row.authorAccountId || currentAccountId === project.leadAccountId);

  const editing = decisions.find((row) => row.id === draft?.id);
  const blocked = !!draft?.id && (!editing || !canEdit(editing));
  useLayoutEffect(() => {
    if (blocked) unavailable.current?.focus();
  }, [blocked]);

  function send(command: Parameters<typeof mutateDecisionOptimistically>[1]) {
    const handle = mutateDecisionOptimistically(session, command);
    void handle.confirmed.catch(() => undefined);
    return handle;
  }

  function close() {
    setDraft(null);
    add.current?.focus();
  }

  function save(text: string) {
    if (!draft || !canWrite || !currentAccountId || blocked || submitting.current) return false;
    const input = { projectId: project.id, id: draft.id ?? crypto.randomUUID(), text };
    if (!decisionInputSchema.safeParse(input).success) {
      showInfoToast("Use up to 300 characters on one line.");
      return false;
    }
    submitting.current = draft;
    setSaving(true);
    const handle = mutateDecisionOptimistically(
      session,
      draft.id
        ? { type: UPDATE_DECISION_MUTATION, input }
        : { type: ADD_DECISION_MUTATION, input, accountId: currentAccountId },
      () => {
        submitting.current = null;
        setSaving(false);
        if (draft.refusedId) discard(draft.refusedId);
        close();
      },
    );
    void handle.confirmed.catch((reason: unknown) => {
      if (submitting.current !== draft) return;
      submitting.current = null;
      setSaving(false);
      showInfoToast(
        reason instanceof SyncUpgradeRequiredError
          ? "Update Sigo before saving this decision."
          : "Sigo could not save this decision on this device. Try again.",
      );
    });
    return true;
  }

  function edit(row: ProjectDecision) {
    const previous = refused.findLast((item) => item.id === row.id);
    setDraft(
      previous
        ? { id: row.id, text: previous.text, refusedId: previous.mutationId }
        : { id: row.id, text: row.text },
    );
  }

  function takeBack({ id, projectId }: ProjectDecision) {
    const input = { id, projectId };
    const handle = send({ type: TAKE_BACK_DECISION_MUTATION, input });
    recordWorkspaceUndo(handle.mutationId, "Decision taken back", () => {
      send({ type: RESTORE_DECISION_MUTATION, input });
    });
    close();
  }

  const editor = draft && !blocked && canWrite && (
    <ProjectDraft
      label="What was decided?"
      initial={draft.id ? (editing?.text ?? draft.text) : ""}
      noteDraft={{ value: draft.text, change: (text) => setDraft({ ...draft, text }) }}
      saving={saving}
      onSave={save}
      onCancel={close}
    />
  );

  return (
    <section aria-label="Decisions" className="mt-5 min-w-0">
      <div className="mb-1 flex min-h-6 items-center">
        <h2 className="m-0 flex-1 text-body font-semibold">Decisions</h2>
        {canWrite && (
          <Button
            ref={add}
            variant="ghost"
            iconOnly
            size="small"
            className="size-6"
            aria-label="Add a decision"
            aria-disabled={!!draft}
            onClick={() => {
              if (!draft) setDraft({ id: null, text: "" });
            }}
          >
            <Plus aria-hidden="true" />
          </Button>
        )}
      </div>
      {refused.map(
        (item) =>
          item.mutationId !== draft?.refusedId && (
            <div key={item.mutationId} className="py-1 text-body wrap-anywhere">
              <p className="m-0 text-fg-muted">Decision not saved. {item.reason}</p>
              <p className="m-0">{item.text}</p>
              {canWrite && (
                <Button
                  size="small"
                  disabled={!!draft}
                  onClick={() =>
                    setDraft({ id: null, text: item.text, refusedId: item.mutationId })
                  }
                >
                  Add as new decision
                </Button>
              )}
              <Button size="small" variant="ghost" onClick={() => discard(item.mutationId)}>
                Discard
              </Button>
            </div>
          ),
      )}
      {blocked && draft && (
        <div className="py-1 text-body wrap-anywhere">
          <p className="m-0 text-fg-muted">
            {editing
              ? "Ask the author or Project lead to change this decision."
              : "This decision was taken back."}
          </p>
          <p className="m-0">{draft.text}</p>
          <Button ref={unavailable} size="small" onClick={() => setDraft({ ...draft, id: null })}>
            Add as new decision
          </Button>
          <Button size="small" variant="ghost" onClick={close}>
            Cancel
          </Button>
        </div>
      )}
      {draft?.id === null && editor}
      {decisions.length === 0 && !draft && refused.length === 0 && (
        <p className="m-0 py-1 text-body text-fg-subtle">None yet</p>
      )}
      {decisions.map((row) => {
        if (draft?.id === row.id && canEdit(row)) return <div key={row.id}>{editor}</div>;
        const author =
          members.find((member) => member.accountId === row.authorAccountId)?.name ??
          "Former member";
        return (
          <div
            key={row.id}
            className="group relative -mx-2 rounded-row px-2 py-1 text-body focus-within:bg-fill-faint hover:bg-fill-faint"
          >
            <p className="m-0 wrap-anywhere">{row.text}</p>
            <p className="m-0 pr-7 text-label wrap-anywhere text-fg-subtle">
              {author},{" "}
              <time dateTime={new Date(row.createdAt).toISOString()}>
                {formatTaskDetailDate(row.createdAt)}
              </time>
            </p>
            {canEdit(row) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    iconOnly
                    size="small"
                    variant="ghost"
                    disabled={!!draft}
                    aria-label={`Decision actions: ${row.text}`}
                    className="absolute right-1 bottom-0.5 h-5 w-6 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
                  >
                    <MoreHorizontal aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" aria-label={row.text} className="w-40">
                  <DropdownMenuItem onSelect={() => edit(row)}>
                    <Pencil aria-hidden="true" />
                    Edit
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => takeBack(row)}>
                    <Undo2 aria-hidden="true" />
                    Take back
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        );
      })}
    </section>
  );
}
