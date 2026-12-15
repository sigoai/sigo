import { createAnswerOperations } from "./bot-task-orchestrator-answer.ts";
import { createCardOperations, type CardOperations } from "./bot-task-orchestrator-cards.ts";
import { createProofOperations, type ProofOperations } from "./bot-task-orchestrator-proofs.ts";
import { createRunOperations } from "./bot-task-orchestrator-runs.ts";
import {
  createTaskOperations,
  type OrchestratorState,
  type TaskOperations,
} from "./bot-task-orchestrator-tasks.ts";
import type {
  BotTaskOrchestrator,
  BotTaskOrchestratorDeps,
} from "./bot-task-orchestrator-types.ts";

export type {
  BotTaskOrchestrator,
  BotTaskOrchestratorDeps,
  OpenDecisionCardInput,
  RunAsked,
  RunFailureEvent,
  RunInterruptionEvent,
} from "./bot-task-orchestrator-types.ts";
export { toDecisionCardView } from "./bot-task-orchestrator-view.ts";

/** Construct the authoritative Task, DecisionCard, Run, and delivery-proof orchestrator. */
export function createBotTaskOrchestrator(deps: BotTaskOrchestratorDeps): BotTaskOrchestrator {
  const state: OrchestratorState = {
    staleReasons: new Map<string, string>(),
    runRetryHistory: new Map<string, string[]>(),
  };

  let tasks!: TaskOperations;
  let cards!: CardOperations;
  let proofs!: ProofOperations;

  const taskOperations = createTaskOperations(deps, state, () => cards);
  const cardOperations = createCardOperations(deps, state);
  const proofOperations = createProofOperations(deps, state, () => cards);
  const answerOperations = createAnswerOperations(
    deps,
    state,
    () => tasks,
    () => cards,
  );
  const runOperations = createRunOperations(
    deps,
    state,
    () => tasks,
    () => cards,
    () => proofs,
  );

  tasks = taskOperations;
  cards = cardOperations;
  proofs = proofOperations;

  return {
    ...taskOperations,
    ...cardOperations,
    ...proofOperations,
    ...runOperations,
    ...answerOperations,
  };
}
