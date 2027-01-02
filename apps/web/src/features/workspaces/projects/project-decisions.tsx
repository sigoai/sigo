import {
  mutateDecisionOptimistically,
  projectDecisionsCollectionDescriptor,
} from "@sigo/workspaces/client";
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
import { useRef, useState } from "react";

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

export function ProjectDecisions({ project, workspaceContext }: ProjectDetailSlotProps) {
  const { canMutate, session, currentAccountId, members, recordWorkspaceUndo, showInfoToast } =
    workspaceContext;
  const { items } = useWorkspaceSyncCollection(session, projectDecisionsCollectionDescriptor);
  const decisions = items
    .filter((row) => row.projectId === project.id && row.takenBackAt === null)
    .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
  const [draft, setDraft] = useState<string | null>(null);
  const add = useRef<HTMLButtonElement>(null);
  const canWrite = canMutate && currentAccountId !== null;
  const canEdit = (row: ProjectDecision) =>
    canWrite &&
    (currentAccountId === row.authorAccountId || currentAccountId === project.leadAccountId);

  function send(command: Parameters<typeof mutateDecisionOptimistically>[1]) {
    const handle = mutateDecisionOptimistically(session, command);
    void handle.confirmed.catch(() => undefined);
    return handle;
  }

  function close() {
    setDraft(null);
    add.current?.focus();
  }

  function save(text: string, row?: ProjectDecision) {
    if (!canWrite || !currentAccountId || (row && !canEdit(row))) return false;
    const input = { projectId: project.id, id: row?.id ?? crypto.randomUUID(), text };
    if (!decisionInputSchema.safeParse(input).success) {
      showInfoToast("Use up to 300 characters on one line.");
      return false;
    }
    if (row) send({ type: UPDATE_DECISION_MUTATION, input });
    else send({ type: ADD_DECISION_MUTATION, input, accountId: currentAccountId });
    close();
    return true;
  }

  function takeBack({ id, projectId }: ProjectDecision) {
    const input = { id, projectId };
    const handle = send({ type: TAKE_BACK_DECISION_MUTATION, input });
    recordWorkspaceUndo(handle.mutationId, "Decision taken back", () => {
      send({ type: RESTORE_DECISION_MUTATION, input });
    });
    close();
  }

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
            onClick={() => setDraft("new")}
          >
            <Plus aria-hidden="true" />
          </Button>
        )}
      </div>
      {canWrite && draft === "new" && (
        <ProjectDraft label="What was decided?" onSave={save} onCancel={close} />
      )}
      {decisions.length === 0 && draft !== "new" && (
        <p className="m-0 py-1 text-body text-fg-subtle">None yet</p>
      )}
      {decisions.map((row) => {
        if (draft === row.id && canEdit(row)) {
          return (
            <ProjectDraft
              key={row.id}
              initial={row.text}
              label="What was decided?"
              onSave={(text) => save(text, row)}
              onCancel={close}
            />
          );
        }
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
                    aria-label={`Decision actions: ${row.text}`}
                    className="absolute right-1 bottom-0.5 h-5 w-6 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
                  >
                    <MoreHorizontal aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" aria-label={row.text} className="w-40">
                  <DropdownMenuItem onSelect={() => setDraft(row.id)}>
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
