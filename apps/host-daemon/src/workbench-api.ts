import {
  ENVIRONMENT_STREAM_PATH,
  WORKTREE_CATALOG_PATH,
  WORKTREE_ENTER_PATH,
} from "@sigo/environment/contract";
import { AGENT_AVAILABILITY_PATH } from "@sigo/layout/contract";
import { AGENT_LIMITS_PATH } from "@sigo/model-access/contract";
import {
  FINISHED_TERMINAL_SCREEN_PATH,
  SCRATCH_REMOVE_PATH,
  SCRATCH_SUMMON_PATH,
  TERMINAL_PREVIEWS_PATH,
} from "@sigo/terminals/contract";

import { CLI_WORKBENCH_CATALOG_PATH, CLI_WORKBENCH_SCREEN_PATH } from "./cli-workbench-contract.ts";
import { handleEnvironmentStream } from "./environment-stream.ts";
import { agentAvailability, agentLimits } from "./workbench-agent-availability.ts";
import type { WorkbenchAccess, WorkbenchOptions, WorkbenchRequest } from "./workbench-contract.ts";
import { reject } from "./workbench-http.ts";
import { watchLayoutStream } from "./workbench-layout-watch.ts";
import { layout } from "./workbench-layout.ts";
import { removeScratch, summonScratch } from "./workbench-scratch.ts";
import {
  cliWorkbench,
  finishedScreen,
  listDirectory,
  rerun,
  terminalPreviews,
} from "./workbench-terminals.ts";
import { worktrees } from "./workbench-worktrees.ts";

/** Workbench API router (see the module-level comment in `workbench.ts`). */
export async function handleWorkbenchApi(
  request: WorkbenchRequest,
  options: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  if (request.method !== "POST") return reject(405, "method_not_allowed", { Allow: "POST" });

  switch (request.path) {
    case CLI_WORKBENCH_CATALOG_PATH:
    case CLI_WORKBENCH_SCREEN_PATH:
      return cliWorkbench(request, options, access);
    case "/api/terminals":
      return listDirectory(request, options, access);
    case ENVIRONMENT_STREAM_PATH:
      return handleEnvironmentStream(request, options.coreSessions.projection, access);
    case "/api/layout":
    case "/api/layout/edit":
      return layout(request, options, access);
    case WORKTREE_CATALOG_PATH:
    case WORKTREE_ENTER_PATH:
      return worktrees(request, options, access);
    case AGENT_AVAILABILITY_PATH:
      return agentAvailability(request, options, access);
    case AGENT_LIMITS_PATH:
      return agentLimits(request, options, access);
    case "/api/layout/watch":
      return watchLayoutStream(request, options, access);
    case "/api/terminal/rerun":
      return rerun(request, options, access);
    case SCRATCH_SUMMON_PATH:
      return summonScratch(request, options, access);
    case SCRATCH_REMOVE_PATH:
      return removeScratch(request, options, access);
    case FINISHED_TERMINAL_SCREEN_PATH:
      return finishedScreen(request, options, access);
    case TERMINAL_PREVIEWS_PATH:
      return terminalPreviews(request, options, access);
    default:
      return reject(404, "not_found");
  }
}
