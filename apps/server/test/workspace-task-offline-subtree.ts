import {
  createTaskOptimistically,
  deleteTaskOptimistically,
  tasksCollectionDescriptor,
} from "@sigo/tasks/client";
import type { WorkspaceMutationRejection, WorkspaceSyncSession } from "@sigo/workspaces/client";
import { expect } from "vitest";

export async function verifyOfflineSubtreeReplay(
  ownerSession: WorkspaceSyncSession,
  memberSession: WorkspaceSyncSession,
  setMemberOnline: (online: boolean) => void,
  rejections: readonly WorkspaceMutationRejection[],
): Promise<void> {
  const parent = await createTaskOptimistically(ownerSession, {
    title: "Parent with sub-tasks",
  }).confirmed;
  const child = await createTaskOptimistically(ownerSession, {
    title: "Descendant survives legacy delete",
    parentTaskId: parent.id,
  }).confirmed;
  const memberTasks = memberSession.getCollection(tasksCollectionDescriptor);
  await expect.poll(() => memberTasks.get(child.id)?.parentTaskId).toBe(parent.id);

  setMemberOnline(false);
  await expect.poll(() => memberSession.getStatus()).toBe("disconnected");
  const legacyDelete = memberSession.mutate({
    mutationId: "mut-legacy-only-id",
    type: "tasks.delete",
    payload: { id: parent.id },
    optimistic: [{ collection: "tasks", op: "delete", id: parent.id }],
  });
  const legacyRejection = legacyDelete.catch((error: unknown) => error);
  const offlineCreate = createTaskOptimistically(memberSession, {
    title: "Offline child",
    parentTaskId: child.id,
  });
  const ownerTasks = ownerSession.getCollection(tasksCollectionDescriptor);
  await expect.poll(() => memberSession.getPendingCount()).toBe(2);
  expect(memberTasks.get(parent.id)).toBeUndefined();
  expect(memberTasks.get(child.id)).toBeDefined();

  setMemberOnline(true);
  memberSession.reconnect();
  await expect(legacyRejection).resolves.toMatchObject({ code: "INVALID_MUTATION" });
  await offlineCreate.confirmed;
  expect(rejections).toContainEqual(
    expect.objectContaining({
      mutationId: "mut-legacy-only-id",
      reason: "This Task has sub-tasks. Upgrade Sigo and retry the deletion.",
    }),
  );
  expect(memberTasks.get(parent.id)).toBeDefined();
  expect(ownerTasks.get(child.id)?.parentTaskId).toBe(parent.id);

  setMemberOnline(false);
  await expect.poll(() => memberSession.getStatus()).toBe("disconnected");
  const recovered = createTaskOptimistically(memberSession, {
    title: "Offline child with deleted parent",
    parentTaskId: child.id,
  });
  await deleteTaskOptimistically(ownerSession, { id: child.id, subtree: true });
  setMemberOnline(true);
  memberSession.reconnect();
  await expect(recovered.confirmed).resolves.toMatchObject({
    title: "Offline child with deleted parent",
    parentTaskId: null,
    projectId: null,
  });
}
