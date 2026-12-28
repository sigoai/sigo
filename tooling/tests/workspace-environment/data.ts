import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";

import { fakeGitHub } from "../../../apps/server/test/fake-github.ts";
import { startService } from "../../../apps/server/test/service.ts";
import { seedDemoWorkspace } from "./demo.ts";
import { createSeedWorkspace, seedRequest, signInSeedAccount } from "./seed-workspace.ts";

// The data a Workspace environment starts with. The data directory itself records whether data was written: it appears in
// one rename after everything is in it, so an interrupted or failed seed is never taken for a finished one, and nothing
// that a person renames or deletes later brings the seed back.

export const WORKSPACE_DATA = ["demo", "empty", "large"] as const;
export type WorkspaceData = (typeof WORKSPACE_DATA)[number];

const LARGE_TASKS = 10_000;
const LARGE_COMMENTS = 50_000;

export type WorkspaceDataResult =
  | { readonly state: "kept" }
  | { readonly state: "created"; readonly data: WorkspaceData }
  /** Nothing was written: the Service starts empty. */
  | { readonly state: "failed"; readonly data: WorkspaceData; readonly error: unknown };

/** Fills `directory` when it does not exist yet; `write` gets a draft directory that replaces it when all is written. */
export async function prepareWorkspaceData(
  directory: string,
  data: WorkspaceData,
  write: (draft: string) => Promise<void>,
): Promise<WorkspaceDataResult> {
  if (existsSync(directory)) return { state: "kept" };
  const draft = `${directory}.draft`;
  rmSync(draft, { recursive: true, force: true });
  mkdirSync(draft, { recursive: true, mode: 0o700 });
  try {
    if (data !== "empty") await write(draft);
    renameSync(draft, directory);
    return { state: "created", data };
  } catch (error: unknown) {
    rmSync(draft, { recursive: true, force: true });
    return { state: "failed", data, error };
  }
}

/**
 * Writes `data` with a Service of its own that is gone afterwards. The bulk-tasks Worker that writes `large` therefore
 * never serves the environment, which always runs the real one.
 */
export async function writeWorkspaceData(
  data: Exclude<WorkspaceData, "empty">,
  options: { persistRoot: string; origin: string; bundleRoot?: string },
): Promise<void> {
  const github = fakeGitHub();
  const service = await startService({
    ...options,
    outbound: github.outbound,
    bulkTasksHost: data === "large",
  });
  try {
    const ada = await signInSeedAccount(service, github);
    if (data === "demo") return await seedDemoWorkspace(service, ada);
    const workspaceId = await createSeedWorkspace(service, ada, {
      name: "Large Workspace",
      key: "BIG",
      color: "tile-1",
    });
    await seedRequest(service, ada.sessionToken, "/__test/seed-tasks", {
      workspaceId,
      count: LARGE_TASKS,
      ownerAccountIds: [ada.accountId],
      nested: true,
      labels: true,
      comments: LARGE_COMMENTS,
    });
  } finally {
    await service.dispose();
  }
}
