import { DEFAULT_TASK_STATUSES, TASK_STATUSES_COLLECTION } from "@sigo/tasks/contract";
import {
  MARK_MET_MUTATION,
  PROJECT_OUTCOMES_COLLECTION,
  REOPEN_OUTCOME_MUTATION,
  UPDATE_OUTCOME_MUTATION,
} from "@sigo/workspaces/contract";
import {
  openWorkspaceSyncSession,
  projectOutcomesCollectionDescriptor,
  useWorkspaceSyncCollection,
} from "@sigo/workspaces/headless";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { MEMBERS, NOW, WORKSPACE } from "../../tasks/task-list-test-fixture.tsx";
import { WORKSPACE_SYNC_COLLECTIONS } from "../../tasks/workspace-sync-collections.ts";
import {
  useWorkspaceTasksSession,
  WorkspaceTasksSyncProvider,
} from "../../tasks/workspace-tasks-sync-context.tsx";
import { ProjectDraft } from "./project-text-field.tsx";
import { useProjectOutcomes } from "./use-project-outcomes.ts";

function Outcomes() {
  const { session } = useWorkspaceTasksSession();
  const { items } = useWorkspaceSyncCollection(session, projectOutcomesCollectionDescriptor);
  const actions = useProjectOutcomes(items);
  const note = actions.note;
  return (
    <>
      {items.map(({ id, projectId, sentence, metAt }) => (
        <button
          type="button"
          key={id}
          onClick={() =>
            actions.mark(
              { id, projectId },
              metAt === null ? MARK_MET_MUTATION : REOPEN_OUTCOME_MUTATION,
            )
          }
        >
          {metAt === null ? "Mark as met" : "Not met yet"} {sentence}
        </button>
      ))}
      {note && (
        <ProjectDraft
          key={note.id}
          label="What is missing?"
          onCancel={actions.dismissNote}
          onSave={(value, onQueued) => {
            const input = { projectId: note.projectId, id: note.id, note: value };
            return actions.send({ type: UPDATE_OUTCOME_MUTATION, input }, () => {
              onQueued();
              actions.dismissNote();
            })?.confirmed;
          }}
        />
      )}
    </>
  );
}

it("keeps the full reopen note for A when B is marked as met", async () => {
  const projectId = crypto.randomUUID();
  const a = {
    id: crypto.randomUUID(),
    projectId,
    sentence: "A",
    orderKey: "A",
    note: null,
    metAt: NOW,
    metBy: "acc-zio",
    deletedAt: null,
  };
  const b = {
    ...a,
    id: crypto.randomUUID(),
    sentence: "B",
    orderKey: "B",
    metAt: null,
    metBy: null,
  };
  const session = openWorkspaceSyncSession({
    workspaceId: WORKSPACE.id,
    serviceOrigin: "https://api.sigo.sh",
    getToken: () => "test-token",
    collections: WORKSPACE_SYNC_COLLECTIONS,
    indexedDB: null,
    broadcastChannel: null,
    autoReconnect: false,
    connectWebSocket: () => new Promise(() => undefined),
    storage: {
      loadInitialState: async () => ({
        seq: 1,
        workspaceKey: WORKSPACE.key,
        role: "owner",
        collections: {
          [TASK_STATUSES_COLLECTION]: DEFAULT_TASK_STATUSES,
          [PROJECT_OUTCOMES_COLLECTION]: [a, b],
        },
      }),
      saveSnapshot: async () => undefined,
      saveDelta: async () => undefined,
      clear: async () => undefined,
    },
    outbox: {
      enqueue: () => new Promise(() => undefined),
      pendingCount: () => 0,
    },
  });
  try {
    await session.localReady;
    const view = render(
      <WorkspaceTasksSyncProvider workspace={WORKSPACE} members={MEMBERS} sessionOverride={session}>
        <Outcomes />
      </WorkspaceTasksSyncProvider>,
    );
    fireEvent.click(screen.getByText("Not met yet A"));
    const field = screen.getByRole("textbox", { name: "What is missing?" });
    const draft = "  Refund test missing 缺少退款测试  ";
    fireEvent.change(field, { target: { value: draft } });
    fireEvent.click(screen.getByText("Mark as met B"));
    expect(screen.getByText("Not met yet B")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "What is missing?" })).toHaveValue(draft);
    fireEvent.click(screen.getByText("Add note"));
    const outcomes = session.getCollection(projectOutcomesCollectionDescriptor);
    expect(outcomes.get(a.id)?.note).toBe("Refund test missing 缺少退款测试");
    expect(outcomes.get(b.id)?.note).toBeNull();
    view.unmount();
  } finally {
    session.close();
  }
});
