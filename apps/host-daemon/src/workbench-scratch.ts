import {
  isWriteOutcomeUnknown,
  type CoreSession,
  type CoreSessions,
} from "@sigo/environment/server";
import { createLocalWorktreeSource, createMachineWorktreeSource } from "@sigo/files/server";
import {
  scratchReferenceRequestSchema,
  scratchSummonRequestSchema,
  type ScratchRemoveReceipt,
  type ScratchSummonReceipt,
  type ScratchSummonTarget,
} from "@sigo/terminals/contract";
import { ScratchTerminals, TerminalUnavailable } from "@sigo/terminals/server";
import { z } from "zod";

import {
  authorizeFilePaneTarget,
  isValidAbsoluteFilePath,
  parentDirectoryOfFile,
  resolveSpaceCwd,
} from "./root-target.ts";
import type { WorkbenchAccess, WorkbenchOptions, WorkbenchRequest } from "./workbench-contract.ts";
import { reject, send } from "./workbench-http.ts";

/** Scratch terminal summon and remove routes (Decision 0113, SIGO-606/611). */
const fallbackScratches = new WeakMap<CoreSessions, ScratchTerminals>();

export function scratchCoordinator(options: WorkbenchOptions): ScratchTerminals {
  if (options.scratches) return options.scratches;
  let coordinator = fallbackScratches.get(options.coreSessions);
  if (!coordinator) {
    coordinator = new ScratchTerminals(options.coreSessions, options.environmentId);
    fallbackScratches.set(options.coreSessions, coordinator);
  }
  return coordinator;
}

const localScratchAuthSource = createLocalWorktreeSource();

/** Shared auth, proof, control-permission, abort, and error mapping for Scratch workbench routes. */
async function runScratchRequest<TInput, TResult extends object>(
  request: WorkbenchRequest,
  access: WorkbenchAccess,
  schema: z.ZodType<TInput>,
  run: (input: TInput, signal: AbortSignal) => Promise<TResult | Response>,
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  if (await access.authorize("layout-edit", body)) return reject(403, "invalid_proof");
  const parsed = schema.safeParse(body);
  if (!parsed.success) return reject(400, "invalid_request");
  if (!access.mayControl()) return reject(403, "control_denied");
  const controller = new AbortController();
  const release = access.watch(controller);
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
  try {
    const outcome = await run(parsed.data, signal);
    if (!access.active()) return reject(401, "session_required");
    return outcome instanceof Response ? outcome : send(200, outcome);
  } catch (error) {
    if (isWriteOutcomeUnknown(error)) {
      return send(504, { error: "outcome_unknown", outcomeUnknown: true });
    }
    if (!access.active()) return reject(401, "session_required");
    if (error instanceof TerminalUnavailable) return reject(404, "terminal_unavailable");
    return reject(503, "core_unavailable");
  } finally {
    release();
  }
}

async function resolveScratchTargetCore(
  options: WorkbenchOptions,
  environmentId: string,
  coreId: string,
  signal: AbortSignal,
): Promise<CoreSession | undefined> {
  if (environmentId !== options.environmentId) return undefined;
  return options.coreSessions.find(coreId, signal);
}

async function resolveAuthRootPath(
  coreSessions: CoreSessions,
  targetCore: CoreSession,
  cwd: string,
  signal: AbortSignal,
): Promise<string> {
  if (!targetCore.machine) {
    return (await localScratchAuthSource.resolveRoot(cwd, signal)).rootPath;
  }
  const machineSource = createMachineWorktreeSource({
    machineId: targetCore.machine.id,
    resolveMachine: async (_id, opSignal) =>
      (await coreSessions.find(targetCore.coreId, opSignal))?.machine,
  });
  // Fail closed: let resolveRoot reject so authorizeFilePaneTarget skips unresolvable terminals instead of trusting raw cwd.
  return (await machineSource.resolveRoot(cwd, signal)).rootPath;
}

async function summonScratchTarget(
  target: ScratchSummonTarget,
  options: WorkbenchOptions,
  signal: AbortSignal,
): Promise<ScratchSummonReceipt | Response> {
  if (target.kind === "terminal") {
    return scratchCoordinator(options).summon(target.reference, signal);
  }
  if (target.kind === "file") {
    if (!isValidAbsoluteFilePath(target.path)) return reject(400, "invalid_request");
    const core = await resolveScratchTargetCore(
      options,
      target.environmentId,
      target.coreId,
      signal,
    );
    if (!core) return reject(404, "terminal_unavailable");
    const authorization = await authorizeFilePaneTarget(
      options.coreSessions,
      options.environmentId,
      target,
      signal,
      (targetCore, cwd, opSignal) =>
        resolveAuthRootPath(options.coreSessions, targetCore, cwd, opSignal),
    );
    if (!authorization) return reject(403, "outside_root");
    const parentDir = parentDirectoryOfFile(target.path, Boolean(core.machine));
    return scratchCoordinator(options).summonForCwd(core, parentDir, signal);
  }
  const core = await resolveScratchTargetCore(options, target.environmentId, target.coreId, signal);
  if (!core) return reject(404, "terminal_unavailable");
  const cwd = await resolveSpaceCwd(
    core,
    target.spaceId,
    signal,
    options.repositories?.cwds(core.coreId),
  );
  if (!cwd) return reject(404, "terminal_unavailable");
  return scratchCoordinator(options).summonForCwd(core, cwd, signal);
}

/** Summon or reuse the per-root Scratch terminal for the focused terminal, File pane, or Space (Decision 0113, SIGO-606). */
export function summonScratch(
  request: WorkbenchRequest,
  options: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  return runScratchRequest(request, access, scratchSummonRequestSchema, (data, signal) => {
    const target: ScratchSummonTarget =
      "target" in data ? data.target : { kind: "terminal", reference: data.reference };
    return summonScratchTarget(target, options, signal);
  });
}

/** Remove an exited or active Scratch terminal from core (`terminal.kill` + `terminal.rm`; Decision 0113, SIGO-611). */
export function removeScratch(
  request: WorkbenchRequest,
  options: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  return runScratchRequest(
    request,
    access,
    scratchReferenceRequestSchema,
    async ({ reference }, signal) => {
      await scratchCoordinator(options).remove(reference, signal);
      return { removed: true } satisfies ScratchRemoveReceipt;
    },
  );
}
