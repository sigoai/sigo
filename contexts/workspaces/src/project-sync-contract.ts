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

/** Project rows, events and mutations in the Workspace sync contract. */
export const PROJECTS_SYNC_CONTRACT: WorkspaceSyncContractPart = {
  collections: {
    [PROJECTS_COLLECTION]: workspaceProjectSchema,
    [PROJECT_EVENTS_COLLECTION]: projectEventSchema,
  },
  mutations: {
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
