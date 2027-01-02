import {
  ADD_DECISION_MUTATION,
  UPDATE_DECISION_MUTATION,
  TAKE_BACK_DECISION_MUTATION,
  RESTORE_DECISION_MUTATION,
  PROJECT_DECISIONS_COLLECTION,
  decisionIdentitySchema,
  decisionInputSchema,
  decisionResultSchema,
  type ProjectDecision,
} from "../project-decision-contract.ts";
import type { WorkspaceOptimisticOp, WorkspaceSyncSession } from "./workspace-sync-client.ts";

type Identity = Pick<ProjectDecision, "id" | "projectId">;
type DecisionCommand =
  | { type: typeof ADD_DECISION_MUTATION; input: Identity & { text: string }; accountId: string }
  | { type: typeof UPDATE_DECISION_MUTATION; input: Identity & { text: string } }
  | {
      type: typeof TAKE_BACK_DECISION_MUTATION | typeof RESTORE_DECISION_MUTATION;
      input: Identity;
    };

export function mutateDecisionOptimistically(
  session: WorkspaceSyncSession,
  command: DecisionCommand,
  onQueued?: () => void,
): { mutationId: string; confirmed: Promise<ProjectDecision> } {
  const { type, input } = command;
  const mutationId = crypto.randomUUID();
  const collection = PROJECT_DECISIONS_COLLECTION;
  const send = (payload: Identity, optimistic: WorkspaceOptimisticOp) => {
    const confirmed = session
      .mutate({ type, mutationId, payload, optimistic: [optimistic], onQueued })
      .then(({ result }) => decisionResultSchema.parse(result).decision);
    return { mutationId, confirmed };
  };
  if (type === ADD_DECISION_MUTATION) {
    const payload = decisionInputSchema.parse(input);
    const item: ProjectDecision = {
      ...payload,
      createdAt: Date.now(),
      authorAccountId: command.accountId,
      takenBackAt: null,
    };
    return send(payload, { collection, op: "upsert", item });
  }
  const { id, projectId } = input;
  const payload =
    type === UPDATE_DECISION_MUTATION
      ? decisionInputSchema.parse(input)
      : decisionIdentitySchema.parse(input);
  const patch =
    "text" in payload
      ? { text: payload.text }
      : { takenBackAt: type === TAKE_BACK_DECISION_MUTATION ? Date.now() : null };
  return send(payload, {
    collection,
    op: "patch",
    id,
    patch,
    when: [{ field: "projectId", op: "eq", value: projectId }],
  });
}
