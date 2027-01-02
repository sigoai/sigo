import type { WorkspaceSyncContractPart } from "./contract/sync-contract-part.ts";
import {
  CREATE_PROJECT_MUTATION,
  DELETE_PROJECT_MUTATION,
  PROJECTS_COLLECTION,
  PROJECT_EVENTS_COLLECTION,
  RESTORE_PROJECT_MUTATION,
  UPDATE_PROJECT_MUTATION,
  createProjectInputSchema,
  projectEventSchema,
  projectLifecycleInputSchema,
  projectMutationResultSchema,
  updateProjectInputSchema,
  workspaceProjectSchema,
} from "./project-contract.ts";
import {
  PROJECT_DECISIONS_COLLECTION,
  ADD_DECISION_MUTATION,
  projectDecisionSchema,
  decisionInputSchema,
  decisionResultSchema,
  decisionIdentitySchema,
  UPDATE_DECISION_MUTATION,
  TAKE_BACK_DECISION_MUTATION,
  RESTORE_DECISION_MUTATION,
} from "./project-decision-contract.ts";
import {
  ADD_EVIDENCE_MUTATION,
  REMOVE_EVIDENCE_MUTATION,
  PROJECT_EVIDENCE_COLLECTION,
  addEvidenceInputSchema,
  evidenceIdentitySchema,
  evidenceResultSchema,
  projectEvidenceSchema,
} from "./project-evidence-contract.ts";
import {
  MARK_MET_MUTATION,
  REOPEN_OUTCOME_MUTATION,
  outcomeIdentitySchema,
  UPDATE_OUTCOME_MUTATION,
  updateOutcomeInputSchema,
  MOVE_OUTCOME_MUTATION,
  moveOutcomeInputSchema,
  DELETE_OUTCOME_MUTATION,
  ADD_OUTCOME_MUTATION,
  PROJECT_OUTCOMES_COLLECTION,
  addOutcomeInputSchema,
  outcomeResultSchema,
  projectOutcomeSchema,
} from "./project-outcome-contract.ts";
import {
  PINNED_PROJECTS_QUERY,
  pinnedProjectsSchema,
  PROJECT_PINS_COLLECTION,
  SET_PROJECT_PIN_MUTATION,
  projectPinSchema,
  setProjectPinInputSchema,
  setProjectPinResultSchema,
} from "./project-pin-contract.ts";

/** Project rows, events and mutations in the Workspace sync contract. */
export const PROJECTS_SYNC_CONTRACT: WorkspaceSyncContractPart = {
  collections: {
    [PROJECT_PINS_COLLECTION]: projectPinSchema,
    [PROJECT_EVIDENCE_COLLECTION]: projectEvidenceSchema,
    [PROJECT_DECISIONS_COLLECTION]: projectDecisionSchema,
    [PROJECT_OUTCOMES_COLLECTION]: projectOutcomeSchema,
    [PROJECTS_COLLECTION]: workspaceProjectSchema,
    [PROJECT_EVENTS_COLLECTION]: projectEventSchema,
  },
  queries: { [PINNED_PROJECTS_QUERY]: pinnedProjectsSchema },
  mutations: {
    [SET_PROJECT_PIN_MUTATION]: {
      input: setProjectPinInputSchema,
      result: setProjectPinResultSchema,
    },
    [ADD_EVIDENCE_MUTATION]: { input: addEvidenceInputSchema, result: evidenceResultSchema },
    [REMOVE_EVIDENCE_MUTATION]: { input: evidenceIdentitySchema, result: evidenceResultSchema },
    [UPDATE_DECISION_MUTATION]: { input: decisionInputSchema, result: decisionResultSchema },
    [TAKE_BACK_DECISION_MUTATION]: { input: decisionIdentitySchema, result: decisionResultSchema },
    [RESTORE_DECISION_MUTATION]: { input: decisionIdentitySchema, result: decisionResultSchema },
    [ADD_DECISION_MUTATION]: { input: decisionInputSchema, result: decisionResultSchema },
    [MARK_MET_MUTATION]: { input: outcomeIdentitySchema, result: outcomeResultSchema },
    [REOPEN_OUTCOME_MUTATION]: { input: outcomeIdentitySchema, result: outcomeResultSchema },
    [UPDATE_OUTCOME_MUTATION]: { input: updateOutcomeInputSchema, result: outcomeResultSchema },
    [MOVE_OUTCOME_MUTATION]: { input: moveOutcomeInputSchema, result: outcomeResultSchema },
    [DELETE_OUTCOME_MUTATION]: { input: outcomeIdentitySchema, result: outcomeResultSchema },
    [ADD_OUTCOME_MUTATION]: { input: addOutcomeInputSchema, result: outcomeResultSchema },
    [CREATE_PROJECT_MUTATION]: {
      input: createProjectInputSchema,
      result: projectMutationResultSchema,
    },
    [UPDATE_PROJECT_MUTATION]: {
      input: updateProjectInputSchema,
      result: projectMutationResultSchema,
    },
    [DELETE_PROJECT_MUTATION]: {
      input: projectLifecycleInputSchema,
      result: projectMutationResultSchema,
    },
    [RESTORE_PROJECT_MUTATION]: {
      input: projectLifecycleInputSchema,
      result: projectMutationResultSchema,
    },
  },
};
