import {
  createDocumentOptimistically,
  setDocumentProjectOptimistically,
} from "@sigo/documents/client";
import { createDocumentId, type WorkspaceDocumentListItem } from "@sigo/documents/contract";
import { useWorkspaceDocuments } from "@sigo/documents/headless";
import { Link } from "@tanstack/react-router";
import { FileText, Plus } from "lucide-react";
import { useState } from "react";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
  Input,
  NativeSelect,
  NativeSelectOption,
} from "../../../ui/index.ts";
import { formatTaskDetailDate } from "../../tasks/task-detail-helpers.ts";
import { documentLink } from "../workspaces-links.ts";
import type { ProjectDetailSlotProps } from "./project-detail-slot-props.ts";
import { isActiveProject, useWorkspaceProjects } from "./workspace-projects.ts";

export function useProjectDocuments({
  project,
  workspaceContext: { session },
}: ProjectDetailSlotProps) {
  const { items } = useWorkspaceDocuments(session);
  const documents: WorkspaceDocumentListItem[] = [];
  const childrenByParent = new Map<string, WorkspaceDocumentListItem[]>();
  if (isActiveProject(project)) {
    for (const document of items) {
      if (document.deletedAt !== null) continue;
      if (document.parentId === null) {
        if (document.projectId === project.id) documents.push(document);
      } else {
        const siblings = childrenByParent.get(document.parentId);
        if (siblings) siblings.push(document);
        else childrenByParent.set(document.parentId, [document]);
      }
    }

    // Starting at assigned roots also keeps orphans and disconnected cycles out of the list.
    for (const document of documents) {
      const children = childrenByParent.get(document.id);
      if (children) documents.push(...children);
    }
  }
  documents.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  return { items, documents };
}

function NewDocumentDialog({
  project,
  workspaceContext: { session, canMutate },
}: ProjectDetailSlotProps) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setTitle("");
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          size="small"
          leftIcon={<Plus className="size-3" aria-hidden="true" />}
        >
          New Document
        </Button>
      </DialogTrigger>
      <DialogContent size="sm">
        <DialogTitle>New Document</DialogTitle>
        <DialogDescription>Create a Document in {project.name}.</DialogDescription>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canMutate || !title.trim()) return;
            void createDocumentOptimistically(session, {
              id: createDocumentId(),
              title,
              projectId: project.id,
            }).catch(() => undefined);
            setOpen(false);
            setTitle("");
          }}
        >
          <Input
            label="Document title"
            value={title}
            maxLength={256}
            onChange={(event) => setTitle(event.target.value)}
          />
          <Button type="submit" variant="primary" className="self-end" disabled={!title.trim()}>
            Create Document
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AddExistingDocumentDialog({
  project,
  workspaceContext: { session, canMutate },
  items,
}: ProjectDetailSlotProps & { items: readonly WorkspaceDocumentListItem[] }) {
  const { items: projects } = useWorkspaceProjects(session);
  const projectNames = new Map(projects.filter(isActiveProject).map(({ id, name }) => [id, name]));
  const roots = items
    .filter(
      ({ deletedAt, parentId, projectId }) =>
        deletedAt === null && parentId === null && projectId !== project.id,
    )
    .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  const [open, setOpen] = useState(false);
  const [id, setId] = useState("");
  const selected = roots.some((root) => root.id === id) ? id : "";
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setId("");
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" size="small">
          Add existing...
        </Button>
      </DialogTrigger>
      <DialogContent size="sm">
        <DialogTitle>Add existing Document</DialogTitle>
        <DialogDescription>
          Add a root Document and its children to {project.name}.
        </DialogDescription>
        {roots.length === 0 ? (
          <p className="text-body text-fg-muted">There are no other root Documents to add.</p>
        ) : (
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!canMutate || !selected) return;
              const mutation = setDocumentProjectOptimistically(session, {
                id: selected,
                projectId: project.id,
              });
              if (!mutation) return;
              void mutation.catch(() => undefined);
              setOpen(false);
              setId("");
            }}
          >
            <NativeSelect
              aria-label="Document"
              className="max-w-full"
              value={selected}
              onChange={(event) => setId(event.target.value)}
            >
              <NativeSelectOption value="" disabled>
                Choose a Document
              </NativeSelectOption>
              {roots.map((root) => {
                const source = root.projectId ? projectNames.get(root.projectId) : undefined;
                return (
                  <NativeSelectOption key={root.id} value={root.id}>
                    {source ? `${root.title} (${source})` : root.title}
                  </NativeSelectOption>
                );
              })}
            </NativeSelect>
            <Button type="submit" variant="primary" className="self-end" disabled={!selected}>
              Add Document
            </Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function ProjectDocumentsSlot({
  items,
  documents,
  ...props
}: ProjectDetailSlotProps & {
  items: readonly WorkspaceDocumentListItem[];
  documents: readonly WorkspaceDocumentListItem[];
}) {
  const {
    project,
    workspaceContext: { workspace, canMutate },
  } = props;
  return (
    <div className="min-w-0">
      <div className="flex min-h-11 flex-wrap items-center gap-x-1.5 gap-y-1">
        <span className="flex-1 text-label text-fg-subtle">Documents in this Project</span>
        {canMutate && (
          <>
            <AddExistingDocumentDialog {...props} items={items} />
            <NewDocumentDialog {...props} />
          </>
        )}
      </div>
      {documents.length > 0 ? (
        <ul
          aria-label={`Documents in ${project.name}`}
          role="list"
          className="-mx-3 my-0 list-none p-0"
        >
          {documents.map((document) => (
            <li key={document.id}>
              <Link
                {...documentLink(workspace.id, document)}
                className="flex min-h-10 items-center gap-2.5 rounded-row px-3 text-body text-fg no-underline hover:bg-fill-faint focus-visible:ring-2 focus-visible:ring-line-focus"
              >
                <FileText aria-hidden="true" className="size-4 flex-none text-fg-subtle" />
                <span className="min-w-0 flex-1 truncate">{document.title}</span>
                <time
                  dateTime={new Date(document.updatedAt).toISOString()}
                  className="shrink-0 text-label text-fg-subtle"
                >
                  {formatTaskDetailDate(document.updatedAt)}
                </time>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="py-3 text-body text-fg-muted">No Documents in this Project yet.</p>
      )}
    </div>
  );
}
