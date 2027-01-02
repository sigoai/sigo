import type { WorkspaceDocumentListItem } from "@sigo/documents/contract";
import { SyncMutationNotQueuedError, SyncUpgradeRequiredError } from "@sigo/sync-client";
import type { TaskRow } from "@sigo/tasks/contract";
import {
  ADD_EVIDENCE_MUTATION,
  PROJECT_EVIDENCE_COLLECTION,
  REMOVE_EVIDENCE_MUTATION,
  addEvidenceInputSchema,
  type ProjectEvidence,
  type ProjectOutcome,
} from "@sigo/workspaces/contract";
import { Link } from "@tanstack/react-router";
import { Check, FileText, Link2, X } from "lucide-react";
import { useRef, useState } from "react";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Input,
  NativeSelect,
  NativeSelectOption,
} from "../../../ui/index.ts";
import { useWorkspaceTasksSession } from "../../tasks/workspace-tasks-sync-context.tsx";
import { documentLink } from "../workspaces-links.ts";

type Documents = ReadonlyMap<string, WorkspaceDocumentListItem>;

export function evidenceLabel(row: ProjectEvidence, title?: string): string {
  if (row.kind === "document") return title ?? "Document unavailable";
  if (row.kind === "check") return row.command;
  const url = new URL(row.url);
  const pull = /^\/([^/]+\/[^/]+)\/pull\/(\d+)\/?$/.exec(url.pathname);
  if (url.hostname !== "github.com" || !pull) return row.url;
  const suffix = row.url.match(/[?#].*$/u)?.[0] ?? "";
  return `${pull[1]} · PR ${pull[2]}${suffix}`;
}

export function EvidenceRows({
  rows,
  deliveries,
  documents,
  openTask,
}: {
  rows: readonly ProjectEvidence[];
  deliveries: readonly TaskRow[];
  documents: Documents;
  openTask: (task: TaskRow, trigger: HTMLElement) => void;
}) {
  const { workspace, session, canMutate, showInfoToast } = useWorkspaceTasksSession();
  if (!rows.length && !deliveries.length) return null;

  function remove({ id, projectId, outcomeId }: ProjectEvidence) {
    if (!canMutate) return;
    void session
      .mutate({
        mutationId: crypto.randomUUID(),
        type: REMOVE_EVIDENCE_MUTATION,
        payload: { id, projectId, outcomeId },
        optimistic: [{ collection: PROJECT_EVIDENCE_COLLECTION, op: "delete", id }],
      })
      .catch((reason: unknown) => {
        if (reason instanceof SyncMutationNotQueuedError) {
          showInfoToast("Sigo could not remove this evidence on this device. Try again.");
        } else if (reason instanceof SyncUpgradeRequiredError) {
          showInfoToast("Update Sigo before removing this evidence.");
        }
      });
  }

  return (
    <ul aria-label="Evidence" className="m-0 mt-1 list-none p-0">
      {rows.map((row) => {
        const document = row.kind === "document" ? documents.get(row.documentId) : undefined;
        const label = evidenceLabel(row, document?.title);
        const Icon = row.kind === "document" ? FileText : row.kind === "link" ? Link2 : Check;
        return (
          <li key={row.id} className="group flex min-h-8 min-w-0 items-center gap-2.5 text-body-lg">
            <Icon className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
            <span className="min-w-0 flex-1 wrap-anywhere">
              {document ? (
                <Link {...documentLink(workspace.address, document)} className="hover:underline">
                  {label}
                </Link>
              ) : row.kind === "link" ? (
                <a
                  href={row.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:underline"
                >
                  {label}
                </a>
              ) : (
                label
              )}
            </span>
            {row.kind === "check" && (
              <span className="max-w-1/3 text-label wrap-anywhere text-fg-muted">
                {row.summary}
              </span>
            )}
            <span className="relative flex h-8 w-16 shrink-0 items-center justify-end text-label text-fg-subtle">
              {row.kind === "document" ? "Document" : row.kind === "link" ? "Link" : "Check"}
              {canMutate && (
                <Button
                  variant="ghost"
                  size="small"
                  iconOnly
                  aria-label={`Remove evidence: ${label}`}
                  className="absolute inset-0 z-10 size-full justify-end bg-surface-pane opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
                  onClick={() => remove(row)}
                >
                  <X aria-hidden="true" />
                </Button>
              )}
            </span>
          </li>
        );
      })}
      {deliveries.map((task) => (
        <li
          key={`${task.id}:${String(task.delivery?.revision)}`}
          className="flex min-h-8 items-center gap-2.5 text-body-lg"
        >
          <Check className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
          <button
            type="button"
            className="min-w-0 flex-1 cursor-pointer text-left wrap-anywhere hover:underline"
            onClick={(event) => openTask(task, event.currentTarget)}
          >
            {task.identifier} {task.title}{" "}
            <span className="text-label text-fg-muted">r{task.delivery?.revision}</span>
          </button>
          <span className="text-label text-fg-subtle">Delivery</span>
        </li>
      ))}
    </ul>
  );
}

export function EvidenceDialog({
  outcome,
  documents,
  close,
}: {
  outcome: ProjectOutcome;
  documents: Documents;
  close: () => void;
}) {
  const { session, currentAccountId, canMutate } = useWorkspaceTasksSession();
  const [kind, setKind] = useState("document");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const submitted = useRef(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitted.current) close();
      }}
    >
      <DialogContent size="sm">
        <DialogTitle>Add evidence</DialogTitle>
        <DialogDescription>{outcome.sentence}</DialogDescription>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canMutate || !currentAccountId || submitted.current) return;
            const fields = Object.fromEntries(new FormData(event.currentTarget));
            const input = addEvidenceInputSchema.safeParse({
              ...fields,
              kind,
              projectId: outcome.projectId,
              outcomeId: outcome.id,
              id: crypto.randomUUID(),
            });
            if (
              !input.success ||
              (input.data.kind === "document" && !documents.has(input.data.documentId))
            ) {
              setError(
                kind === "document"
                  ? "Choose a Document in this Workspace."
                  : kind === "link"
                    ? "Enter an HTTP or HTTPS link without credentials."
                    : "Enter a command and a result summary.",
              );
              return;
            }
            submitted.current = true;
            setSubmitting(true);
            setError("");
            let queued = false;
            void session
              .mutate({
                mutationId: crypto.randomUUID(),
                type: ADD_EVIDENCE_MUTATION,
                onQueued: () => {
                  queued = true;
                  close();
                },
                payload: input.data,
                optimistic: [
                  {
                    collection: PROJECT_EVIDENCE_COLLECTION,
                    op: "upsert",
                    item: { ...input.data, createdBy: currentAccountId, createdAt: Date.now() },
                  },
                ],
              })
              .catch((reason: unknown) => {
                if (queued) return;
                submitted.current = false;
                setSubmitting(false);
                setError(
                  reason instanceof SyncUpgradeRequiredError
                    ? "Update Sigo before adding evidence."
                    : "Sigo could not save this evidence on this device. Try again.",
                );
              });
          }}
        >
          <fieldset disabled={submitting} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
            <NativeSelect
              aria-label="Evidence type"
              value={kind}
              onChange={(event) => {
                setKind(event.target.value);
                setError("");
              }}
            >
              <NativeSelectOption value="document">Document</NativeSelectOption>
              <NativeSelectOption value="link">Link</NativeSelectOption>
              <NativeSelectOption value="check">Check</NativeSelectOption>
            </NativeSelect>
            {kind === "document" ? (
              <NativeSelect
                name="documentId"
                aria-label="Document"
                className="max-w-full"
                defaultValue=""
              >
                <NativeSelectOption disabled value="">
                  Choose a Document
                </NativeSelectOption>
                {Array.from(documents.values()).map((doc) => (
                  <NativeSelectOption key={doc.id} value={doc.id}>
                    {doc.title}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            ) : kind === "link" ? (
              <Input name="url" label="Link" maxLength={2048} />
            ) : (
              <>
                <Input name="command" label="Command" maxLength={1024} />
                <Input name="summary" label="Result summary" maxLength={1024} />
              </>
            )}
          </fieldset>
          {error && (
            <p role="alert" className="m-0 text-body text-danger">
              {error}
            </p>
          )}
          <Button type="submit" variant="primary" className="self-end" disabled={submitting}>
            Add evidence
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
