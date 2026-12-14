import type { CoreSessions } from "@sigo/environment/server";
import type { AgentAvailability } from "@sigo/layout/contract";
import { agentAvailabilityTargetSchema } from "@sigo/layout/contract";
import { AGENT_LIMIT_AGENTS, agentLimitsRequestSchema } from "@sigo/model-access/contract";
import { probeHostRuntimes } from "@sigo/model-access/server";

import { availabilityOf, coreLoginShell } from "./workbench-agent-launch.ts";
import type {
  LocalHostRuntimes,
  WorkbenchAccess,
  WorkbenchOptions,
  WorkbenchRequest,
} from "./workbench-contract.ts";
import { reject, send } from "./workbench-http.ts";

/** Agent availability and Agent limits routes (ADR-0053, ADR-0057). */
export async function agentAvailability(
  request: WorkbenchRequest,
  { coreSessions, hostRuntimes }: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  if (await access.authorize("layout-edit", body)) return reject(403, "invalid_proof");
  if (!access.mayControl()) return reject(403, "control_denied");
  const target = agentAvailabilityTargetSchema.safeParse(body);
  if (!target.success) return reject(400, "invalid_request");

  const controller = new AbortController();
  const unwatch = access.watch(controller);
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(10_000),
    ...(request.signal ? [request.signal] : []),
  ]);
  const remembered = rememberedAvailability(coreSessions);
  try {
    const core = await coreSessions.find(target.data.coreId, signal);
    if (!core) return reject(404, "core_unavailable");
    // One host runtime discovery per computer (ADR-0057): this computer's is the one Bot settings read.
    // It answers from the stored result at once and refreshes it in the background, throttled.
    const stored = !core.machine ? hostRuntimes?.latest() : undefined;
    if (hostRuntimes && stored) {
      refreshInBackground(hostRuntimes);
      return send(200, availabilityOf(stored));
    }
    const runtimes = await untilAborted(
      !core.machine && hostRuntimes
        ? hostRuntimes.refresh()
        : probeHostRuntimes({ shell: coreLoginShell(core, signal) }).then(
            (probe) => probe?.runtimes,
          ),
      signal,
    );
    if (!access.active()) return reject(401, "session_required");
    if (runtimes && !signal.aborted) {
      const availability = availabilityOf(runtimes);
      remembered.set(target.data.coreId, availability);
      return send(200, availability);
    }
  } catch {
    if (!access.active()) return reject(401, "session_required");
  } finally {
    unwatch();
  }
  // A remote machine that did not answer in time shows the agents it had last time.
  const lastKnown = remembered.get(target.data.coreId);
  if (lastKnown) return send(200, lastKnown);
  return reject(503, "agent_availability_unknown");
}

/** How often opening the Create menu may run this computer's discovery in the background. */
export const BACKGROUND_DISCOVERY_INTERVAL_MS: number = 30_000;
export const backgroundDiscoveryAt: WeakMap<LocalHostRuntimes, number> = new WeakMap();

export function refreshInBackground(hostRuntimes: LocalHostRuntimes): void {
  const last = backgroundDiscoveryAt.get(hostRuntimes);
  const now = Date.now();
  if (last !== undefined && now - last < BACKGROUND_DISCOVERY_INTERVAL_MS) return;
  backgroundDiscoveryAt.set(hostRuntimes, now);
  // Best-effort: the next opening reads whatever this probe stored.
  void hostRuntimes.refresh().catch(() => undefined);
}

/** Last availability each core answered with, so a slow remote machine does not show no agents. */
export const availabilityByCore: WeakMap<
  CoreSessions,
  Map<string, AgentAvailability>
> = new WeakMap();

export function rememberedAvailability(coreSessions: CoreSessions): Map<string, AgentAvailability> {
  let remembered = availabilityByCore.get(coreSessions);
  if (!remembered) {
    remembered = new Map();
    availabilityByCore.set(coreSessions, remembered);
  }
  return remembered;
}

/** `work`, or undefined once `signal` aborts first. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise((resolve, reject) => {
    const abort = () => resolve(undefined);
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export async function agentLimits(
  request: WorkbenchRequest,
  { coreSessions, agentLimits: reader }: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  if (await access.authorize("layout-read", body)) return reject(403, "invalid_proof");
  if (!reader) return reject(501, "agent_limits_unavailable");
  const target = agentLimitsRequestSchema.safeParse(body);
  if (!target.success) return reject(400, "invalid_request");

  const controller = new AbortController();
  const unwatch = access.watch(controller);
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(40_000),
    ...(request.signal ? [request.signal] : []),
  ]);
  try {
    const core = await coreSessions.find(target.data.coreId, signal);
    if (!core) return reject(404, "core_unavailable");
    const limits = await reader.read({
      coreId: target.data.coreId,
      local: !core.machine,
      agents: target.data.agents ?? AGENT_LIMIT_AGENTS,
      exec: async (argv, timeoutSeconds, execSignal) => {
        const result = await core.exec({ argv, cwd: null, timeoutSeconds }, execSignal);
        return result.code === 0 && !result.timedOut && !result.truncated
          ? result.stdout.toString("utf8")
          : undefined;
      },
      signal,
    });
    if (!access.active()) return reject(401, "session_required");
    return send(200, limits);
  } catch {
    if (!access.active()) return reject(401, "session_required");
    return reject(503, "agent_limits_unknown");
  } finally {
    unwatch();
  }
}
