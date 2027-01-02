import { generateManualOrderKey } from "../contract/sort-key.ts";
import {
  ADD_OUTCOME_MUTATION,
  DELETE_OUTCOME_MUTATION,
  MARK_MET_MUTATION,
  MOVE_OUTCOME_MUTATION,
  PROJECT_OUTCOMES_COLLECTION,
  REOPEN_OUTCOME_MUTATION,
  UPDATE_OUTCOME_MUTATION,
  addOutcomeInputSchema,
  moveOutcomeInputSchema,
  outcomeIdentitySchema,
  outcomeResultSchema,
  updateOutcomeInputSchema,
  type OutcomePosition,
  type ProjectOutcome,
} from "../project-outcome-contract.ts";
import { projectOutcomesCollectionDescriptor } from "./workspace-content-collections.ts";
import type { WorkspaceOptimisticOp, WorkspaceSyncSession } from "./workspace-sync-client.ts";

type Identity = Pick<ProjectOutcome, "projectId" | "id">;
type OutcomeCommand =
  | { type: typeof ADD_OUTCOME_MUTATION; input: OutcomePosition & { sentence: string } }
  | {
      type: typeof UPDATE_OUTCOME_MUTATION;
      input: Identity & { sentence?: string; note?: string | null };
    }
  | { type: typeof MOVE_OUTCOME_MUTATION; input: OutcomePosition }
  | { type: typeof DELETE_OUTCOME_MUTATION | typeof REOPEN_OUTCOME_MUTATION; input: Identity }
  | { type: typeof MARK_MET_MUTATION; input: Identity; accountId: string };

function optimisticKey(session: WorkspaceSyncSession, position: OutcomePosition) {
  const { projectId, id, beforeId, afterId } = position;
  const siblings = session
    .getCollection(projectOutcomesCollectionDescriptor)
    .list()
    .filter((row) => row.projectId === projectId && row.deletedAt === null && row.id !== id)
    .sort((a, b) => (a.orderKey < b.orderKey ? -1 : a.orderKey > b.orderKey ? 1 : 0));
  const index = beforeId
    ? siblings.findIndex((row) => row.id === beforeId)
    : afterId
      ? siblings.findIndex((row) => row.id === afterId) + 1
      : siblings.length;
  if (index < 0 || (afterId && siblings[index - 1]?.id !== afterId)) return;
  const low = siblings[index - 1]?.orderKey;
  const high = siblings[index]?.orderKey;
  if (low && high && low >= high) return;
  return generateManualOrderKey(low, high);
}

function patch(id: string, fields: Partial<ProjectOutcome>): WorkspaceOptimisticOp {
  return {
    collection: PROJECT_OUTCOMES_COLLECTION,
    op: "patch",
    id,
    patch: fields,
    when: [{ field: "deletedAt", op: "eq", value: null }],
  };
}

export function mutateOutcomeOptimistically(
  session: WorkspaceSyncSession,
  command: OutcomeCommand,
  onQueued?: () => void,
): { mutationId: string; confirmed: Promise<ProjectOutcome> } | undefined {
  const mutationId = crypto.randomUUID();
  const { type, input } = command;
  const { id, projectId } = input;
  const current = session.getCollection(projectOutcomesCollectionDescriptor).get(id);
  if (
    type !== ADD_OUTCOME_MUTATION &&
    (!current || current.deletedAt !== null || current.projectId !== projectId)
  )
    return;
  const send = (
    payload: Identity,
    optimistic: WorkspaceOptimisticOp,
    related: readonly WorkspaceOptimisticOp[] = [],
  ) => {
    const confirmed = session
      .mutate({ mutationId, type, payload, onQueued, optimistic: [optimistic, ...related] })
      .then(({ result }) => outcomeResultSchema.parse(result).outcome);
    return { mutationId, confirmed };
  };
  switch (type) {
    case ADD_OUTCOME_MUTATION: {
      const payload = addOutcomeInputSchema.parse(input);
      const orderKey = optimisticKey(session, payload);
      if (!orderKey) return;
      const item: ProjectOutcome = {
        id,
        projectId,
        sentence: payload.sentence,
        note: null,
        orderKey,
        metAt: null,
        metBy: null,
        deletedAt: null,
      };
      return send(payload, { collection: PROJECT_OUTCOMES_COLLECTION, op: "upsert", item });
    }
    case MOVE_OUTCOME_MUTATION: {
      const payload = moveOutcomeInputSchema.parse(input);
      const orderKey = optimisticKey(session, payload);
      if (!orderKey) return;
      return send(payload, patch(id, { orderKey }));
    }
    case UPDATE_OUTCOME_MUTATION: {
      const payload = updateOutcomeInputSchema.parse(input);
      const { sentence, note } = payload;
      return send(
        payload,
        patch(id, {
          ...(sentence !== undefined && { sentence }),
          ...(note !== undefined && { note }),
        }),
      );
    }
    case DELETE_OUTCOME_MUTATION: {
      const payload = outcomeIdentitySchema.parse(input);
      return send(
        payload,
        patch(id, { deletedAt: Date.now() }),
        session.optimisticClearOutcomeReferences(payload),
      );
    }
    case MARK_MET_MUTATION:
      return send(
        outcomeIdentitySchema.parse(input),
        patch(id, { metAt: Date.now(), metBy: command.accountId }),
      );
    case REOPEN_OUTCOME_MUTATION:
      return send(outcomeIdentitySchema.parse(input), patch(id, { metAt: null, metBy: null }));
  }
}
