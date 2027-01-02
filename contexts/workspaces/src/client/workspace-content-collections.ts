import {
  PROJECTS_COLLECTION,
  PROJECT_EVENTS_COLLECTION,
  projectEventSchema,
  workspaceProjectSchema,
  type ProjectEvent,
  type WorkspaceProject,
} from "../project-contract.ts";
import {
  PROJECT_DECISIONS_COLLECTION,
  projectDecisionSchema,
  type ProjectDecision,
} from "../project-decision-contract.ts";
import {
  PROJECT_EVIDENCE_COLLECTION,
  projectEvidenceSchema,
  type ProjectEvidence,
} from "../project-evidence-contract.ts";
import {
  PROJECT_OUTCOMES_COLLECTION,
  projectOutcomeSchema,
  type ProjectOutcome,
} from "../project-outcome-contract.ts";
import {
  PROJECT_PINS_COLLECTION,
  projectPinSchema,
  type ProjectPin,
} from "../project-pin-contract.ts";
import {
  defineWorkspaceCollection,
  type WorkspaceSyncCollectionDescriptor,
  type WorkspaceSyncCollectionEntry,
} from "./workspace-sync-client.ts";

export const projectsCollectionDescriptor: WorkspaceSyncCollectionDescriptor<WorkspaceProject> =
  defineWorkspaceCollection({
    name: PROJECTS_COLLECTION,
    schema: workspaceProjectSchema,
    getKey: (project) => project.id,
  });

export const projectEventsCollectionDescriptor: WorkspaceSyncCollectionDescriptor<ProjectEvent> =
  defineWorkspaceCollection({
    name: PROJECT_EVENTS_COLLECTION,
    schema: projectEventSchema,
    getKey: (event) => event.id,
  });

export const projectOutcomesCollectionDescriptor: WorkspaceSyncCollectionDescriptor<ProjectOutcome> =
  defineWorkspaceCollection({
    name: PROJECT_OUTCOMES_COLLECTION,
    schema: projectOutcomeSchema,
    getKey: (outcome) => outcome.id,
  });

export const projectEvidenceCollectionDescriptor: WorkspaceSyncCollectionDescriptor<ProjectEvidence> =
  defineWorkspaceCollection({
    name: PROJECT_EVIDENCE_COLLECTION,
    schema: projectEvidenceSchema,
    getKey: (evidence) => evidence.id,
  });

export const projectDecisionsCollectionDescriptor: WorkspaceSyncCollectionDescriptor<ProjectDecision> =
  defineWorkspaceCollection({
    name: PROJECT_DECISIONS_COLLECTION,
    schema: projectDecisionSchema,
    getKey: (decision) => decision.id,
  });

export const projectPinsCollectionDescriptor: WorkspaceSyncCollectionDescriptor<ProjectPin> =
  defineWorkspaceCollection({
    name: PROJECT_PINS_COLLECTION,
    schema: projectPinSchema,
    getKey: (pin) => pin.id,
  });

export const WORKSPACE_CONTENT_SYNC_COLLECTIONS: readonly WorkspaceSyncCollectionEntry[] = [
  projectsCollectionDescriptor,
  projectEventsCollectionDescriptor,
  projectOutcomesCollectionDescriptor,
  projectEvidenceCollectionDescriptor,
  projectDecisionsCollectionDescriptor,
  projectPinsCollectionDescriptor,
];
