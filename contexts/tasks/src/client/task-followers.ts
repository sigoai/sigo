import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  SET_TASK_FOLLOWING_MUTATION,
  TASK_FOLLOWERS_COLLECTION,
  setTaskFollowingResultSchema,
  taskFollowerId,
  type SetTaskFollowingInput,
} from "../contract/task-followers.ts";
import { taskFollowersCollectionDescriptor } from "./task-collections.ts";

export interface TaskFollowersState {
  readonly accountIds: ReadonlySet<string>;
  /** Nobody is missing. Until then, a person who is not in it may follow the Task all the same. */
  readonly known: boolean;
}

/** Who follows one Task, in the shape of a store. It is read and live while somebody subscribes. */
export interface TaskFollowers {
  getState(): TaskFollowersState;
  getInitialState(): TaskFollowersState;
  subscribe(listener: () => void): () => void;
}

export function createTaskFollowers(session: WorkspaceSyncSession, taskId: string): TaskFollowers {
  const partition = session.getPartition(taskId);
  const followers = partition.getCollection(taskFollowersCollectionDescriptor);
  let current: TaskFollowersState = { accountIds: new Set(), known: false };
  function getState() {
    const known = partition.isLoaded();
    const accountIds = new Set(followers.list().map(({ accountId }) => accountId));
    // The partition also changes with every comment.
    const isSame =
      known === current.known &&
      accountIds.size === current.accountIds.size &&
      [...accountIds].every((id) => current.accountIds.has(id));
    if (!isSame) current = { accountIds, known };
    return current;
  }
  return {
    getState,
    getInitialState: getState,
    subscribe: (listener) => partition.open(listener),
  };
}

/** Follows a Task or stops at once, and tells the Service when it can be reached. */
export function setTaskFollowingOptimistically(
  session: WorkspaceSyncSession,
  input: SetTaskFollowingInput & { readonly accountId: string },
): Promise<boolean> {
  const { taskId, following, accountId } = input;
  const id = taskFollowerId(taskId, accountId);
  const payload: SetTaskFollowingInput = { taskId, following };
  return session
    .mutate({
      mutationId: uuidv7(),
      type: SET_TASK_FOLLOWING_MUTATION,
      payload,
      optimistic: [
        following
          ? {
              collection: TASK_FOLLOWERS_COLLECTION,
              op: "upsert",
              item: { id, taskId, accountId },
            }
          : { collection: TASK_FOLLOWERS_COLLECTION, op: "delete", id },
      ],
    })
    .then((ack) => setTaskFollowingResultSchema.parse(ack.result).following);
}
