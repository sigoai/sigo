import {
  WORKSPACE_SYNC_CONTRACT_OLDEST_VERSION,
  WORKSPACE_SYNC_CONTRACT_VERSION,
} from "@sigo/workspaces/contract";
import {
  createWorkspaceSyncAdapter,
  type SyncContractStep,
  type WorkspaceSyncAdapter,
} from "@sigo/workspaces/server";

import { COMMENT_SUBJECTS_STEP } from "./workspace-sync-step-v4.ts";
import { WAITING_STEP } from "./workspace-sync-step-v6.ts";
import { TASK_WORKFLOW_STEP } from "./workspace-sync-step-v7.ts";
import { PROJECT_OUTCOMES_STEP } from "./workspace-sync-step-v8.ts";

/**
 * How the Service serves clients of each older contract version, the oldest first (ADR-0090). A
 * breaking change adds one step here; `pnpm check:sync-contract` says what the step has to cover and
 * when an old one may go.
 */
export const WORKSPACE_SYNC_STEPS: readonly SyncContractStep[] = [
  COMMENT_SUBJECTS_STEP,
  // v5 differs from v6 only in its recovery envelope.
  { from: 5, collections: {}, mutations: {} },
  WAITING_STEP,
  TASK_WORKFLOW_STEP,
  PROJECT_OUTCOMES_STEP,
];

const adapters = new Map<number, WorkspaceSyncAdapter>();
for (
  let version = WORKSPACE_SYNC_CONTRACT_OLDEST_VERSION;
  version <= WORKSPACE_SYNC_CONTRACT_VERSION;
  version += 1
) {
  adapters.set(version, createWorkspaceSyncAdapter(version, WORKSPACE_SYNC_STEPS));
}

/** The adapter of a version that `readServedSyncContractVersion` accepted. */
export function workspaceSyncAdapter(version: number): WorkspaceSyncAdapter {
  const adapter = adapters.get(version);
  if (!adapter) throw new Error(`Workspace sync contract v${String(version)} is not served.`);
  return adapter;
}
