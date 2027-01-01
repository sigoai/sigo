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

/** Project rows, events and mutations in the Workspace sync contract. */
export const PROJECTS_SYNC_CONTRACT: WorkspaceSyncContractPart = {
  collections: {
    [PROJECT_OUTCOMES_COLLECTION]: projectOutcomeSchema,
    [PROJECTS_COLLECTION]: workspaceProjectSchema,
    [PROJECT_EVENTS_COLLECTION]: projectEventSchema,
  },
  mutations: {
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
