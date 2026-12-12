import type { CoreSessions } from "@sigo/environment/server";
import { readCallerPanes, type CallerPane } from "@sigo/terminals/server";

import type { NativeCaller } from "./native-caller.ts";
import { hostProcessReader, type ProcessIdentity, type ProcessReader } from "./process-identity.ts";

export type AgentContext =
  | { kind: "ordinary" }
  | { kind: "agent"; pane: CallerPane }
  | { kind: "unknown" };

const UNKNOWN = { kind: "unknown" } as const;

/** Kernel PID plus creation identity, every parent link, and fresh local Core facts are required. */
export async function classifyNativeCaller(
  caller: NativeCaller,
  sessions: CoreSessions,
  environmentId: string,
  signal: AbortSignal,
): Promise<AgentContext> {
  if (!caller || caller.uid !== process.geteuid?.()) return UNKNOWN;
  const read = await hostProcessReader();
  if (!read) return UNKNOWN;
  const processes = ancestry(caller, read);
  if (!processes) return UNKNOWN;
  try {
    const panes = await readCallerPanes(sessions, environmentId, signal);
    signal.throwIfAborted();
    if (!processes.every((entry) => sameProcess(entry, read(entry.pid)))) return UNKNOWN;
    return classifyLineage(processes, panes, read);
  } catch {
    return UNKNOWN;
  }
}

function ancestry(
  caller: NonNullable<NativeCaller>,
  read: ProcessReader,
): ProcessIdentity[] | undefined {
  const first = read(caller.pid);
  if (!first || first.uid !== caller.uid || first.started !== caller.started) return;
  const result = [first];
  for (let current = first; result.length < 48;) {
    if (current.parent <= 1) return result;
    const parent = read(current.parent);
    if (!parent || BigInt(parent.started) > BigInt(current.started)) return;
    // A UID transition is not an attributable continuation of this local user's lineage.
    if (parent.uid !== current.uid) return;
    if (result.some(({ pid }) => pid === parent.pid)) return;
    result.push(parent);
    current = parent;
  }
}

function sameProcess(expected: ProcessIdentity, current: ProcessIdentity | undefined): boolean {
  return (
    current?.uid === expected.uid &&
    current.parent === expected.parent &&
    current.group === expected.group &&
    current.foregroundGroup === expected.foregroundGroup &&
    current.started === expected.started
  );
}

function classifyLineage(
  processes: readonly ProcessIdentity[],
  panes: readonly CallerPane[],
  read: ProcessReader,
): AgentContext {
  const matching = panes.filter(({ rootPid }) => processes.some(({ pid }) => pid === rootPid));
  if (!matching.length) return { kind: "ordinary" };
  if (matching.length !== 1) return UNKNOWN;
  const pane = matching[0];
  if (!pane?.reported) return { kind: "ordinary" };
  const { rootPid, foregroundPid, createdAt } = pane;
  if (createdAt === null) return UNKNOWN;
  const root = processes.find(({ pid }) => pid === rootPid);
  if (!root) return UNKNOWN;
  if (Math.abs(root.startedAt - createdAt) > 10_000) return UNKNOWN;
  // Core may report an agent before populating foreground.pid. The live tty's foreground
  // group is a kernel-observed fallback, scoped to the same confirmed Core root.
  const foregroundIdentity = foregroundPid ?? root.foregroundGroup;
  if (foregroundIdentity <= 0) return UNKNOWN;
  const foreground = read(foregroundIdentity);
  if (
    !foreground ||
    foreground.uid !== root.uid ||
    BigInt(foreground.started) < BigInt(root.started)
  )
    return UNKNOWN;
  const ownsForeground = processes.some(({ pid }) => pid === foregroundIdentity);
  // A pane with a reported agent and ambiguous foreground cannot certify an ordinary caller.
  if (!ownsForeground) return UNKNOWN;
  return { kind: "agent", pane };
}
