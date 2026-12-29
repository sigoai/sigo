import { subjectUpdatesCollectionDescriptor } from "@sigo/comments/client";
import type { SubjectUpdate } from "@sigo/comments/contract";
import { documentsCollectionDescriptor } from "@sigo/documents/client";
import type { WorkspaceDocumentListItem } from "@sigo/documents/contract";
import { useShallow, useStore } from "@sigo/state/react";
import { tasksCollectionDescriptor } from "@sigo/tasks/client";
import type { TaskRow } from "@sigo/tasks/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { useWorkspaceSyncCollection } from "@sigo/workspaces/headless";

export type UpdateRow =
  | {
      readonly kind: "task";
      readonly task: TaskRow;
      readonly depth: 0;
      readonly update: SubjectUpdate;
    }
  | {
      readonly kind: "document";
      readonly document: WorkspaceDocumentListItem;
      readonly update: SubjectUpdate;
    };

/** Subscribe only to the subjects with news. A local deletion may precede removal of its update. */
export function useTaskUpdateList(session: WorkspaceSyncSession): readonly UpdateRow[] {
  const { items: updates } = useWorkspaceSyncCollection(
    session,
    subjectUpdatesCollectionDescriptor,
  );
  const tasks = session.getCollection(tasksCollectionDescriptor);
  const documents = session.getCollection(documentsCollectionDescriptor);
  const taskRows = useStore(
    tasks,
    useShallow(() =>
      updates.map(({ subject }) => (subject.kind === "task" ? tasks.get(subject.id) : undefined)),
    ),
  );
  const documentRows = useStore(
    documents,
    useShallow(() =>
      updates.map(({ subject }) =>
        subject.kind === "document" ? documents.get(subject.id) : undefined,
      ),
    ),
  );
  const listed: UpdateRow[] = [];
  for (const [index, update] of updates.entries()) {
    const task = taskRows[index];
    const document = documentRows[index];
    if (task?.deletedAt === null) listed.push({ kind: "task", task, depth: 0, update });
    if (document?.deletedAt === null) listed.push({ kind: "document", document, update });
  }
  return listed.sort(
    ({ update: a }, { update: b }) =>
      Number(a.mentionedAt === null) - Number(b.mentionedAt === null) ||
      b.at - a.at ||
      b.through - a.through,
  );
}
