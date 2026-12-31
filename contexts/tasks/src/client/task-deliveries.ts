import type { WorkspaceSyncSession } from "@sigo/workspaces/client";

import type { TaskDeliveryRow } from "../contract.ts";
import { taskDeliveriesCollectionDescriptor } from "./task-collections.ts";

export interface TaskDeliveriesState {
  /** The newest first. */
  readonly deliveries: readonly TaskDeliveryRow[];
  /** The one whose decision is still on this device alone. */
  readonly unsentId: string | undefined;
  /** None is missing. */
  readonly known: boolean;
}

/** What was delivered on one Task, in the shape of a store. It is live while somebody subscribes. */
export interface TaskDeliveries {
  getState(): TaskDeliveriesState;
  getInitialState(): TaskDeliveriesState;
  subscribe(listener: () => void): () => void;
}

export function createTaskDeliveries(
  session: WorkspaceSyncSession,
  taskId: string,
): TaskDeliveries {
  const partition = session.getPartition(taskId);
  const rows = partition.getCollection(taskDeliveriesCollectionDescriptor);
  let current: TaskDeliveriesState = {
    deliveries: [],
    unsentId: undefined,
    known: false,
  };
  function getState() {
    const known = partition.isLoaded();
    const deliveries = rows.list().toSorted((a, b) => b.revision - a.revision);
    const unsentId = deliveries.find(
      ({ id, decision }) => decision && !rows.getConfirmed(id)?.decision,
    )?.id;
    // The partition also changes with every comment.
    const isSame =
      known === current.known &&
      unsentId === current.unsentId &&
      deliveries.length === current.deliveries.length &&
      deliveries.every((delivery, index) => delivery === current.deliveries[index]);
    if (!isSame) current = { deliveries, unsentId, known };
    return current;
  }
  return { getState, getInitialState: getState, subscribe: (listener) => partition.open(listener) };
}
