import type { CoreSessions } from "@sigo/environment/server";
import {
  type ActiveAgentTerminal,
  type FileTargetLocation,
  type ManagedFilesRoot,
  type TerminalLocation,
} from "@sigo/files/server";
import type { TerminalReference } from "@sigo/terminals/contract";
import type { AgentProjection } from "@sigo/terminals/server";
import { z } from "zod";

const coreCwdSchema = z.string().min(1).max(4096).nullish();
const terminalFactsSchema = z.object({
  address: z.string().optional(),
  name: z.string().nullish(),
  title: z.string().optional(),
  state: z.enum(["live", "finished"]).optional(),
  reported: z.boolean().optional(),
  cwd: coreCwdSchema,
  foreground: z.object({ cwd: coreCwdSchema }).nullish(),
  status: z
    .object({
      state: z.string().optional(),
      app: z.string().optional(),
      title: z.string().optional(),
    })
    .nullish(),
});
const directoryShapeSchema = z.object({
  terminals: z.array(terminalFactsSchema).optional(),
});

export async function resolveTerminalLocation(
  coreSessions: CoreSessions,
  environmentId: string,
  reference: TerminalReference,
  signal: AbortSignal,
): Promise<TerminalLocation | undefined> {
  if (reference.environmentId !== environmentId) return undefined;
  const core = await coreSessions.find(reference.coreId, signal);
  if (!core) return undefined;
  const machine = core.machine;
  const isRemoteMachine = Boolean(machine);
  const machineMeta = machine ? { machineId: machine.id, machineName: machine.name } : {};

  const liveFacts = terminalFactsSchema.safeParse(
    await core.terminal(reference.address, signal).catch(() => undefined),
  );
  const liveCwd = liveFacts.data?.foreground?.cwd ?? liveFacts.data?.cwd;
  if (liveCwd) {
    return { cwd: liveCwd, isRemoteMachine, ...machineMeta };
  }

  // Fallback for minimal protocol fixtures whose directory carries terminal cwd without terminal.get.
  const directory = directoryShapeSchema.safeParse(core.directory);
  const listed = directory.data?.terminals?.find((item) => item.address === reference.address);
  const listedCwd = listed?.foreground?.cwd ?? listed?.cwd;
  if (listedCwd) {
    return { cwd: listedCwd, isRemoteMachine, ...machineMeta };
  }
  return undefined;
}

export async function resolveFileTargetLocation(
  coreSessions: CoreSessions,
  environmentId: string,
  target: { readonly environmentId: string; readonly coreId: string },
  signal: AbortSignal,
): Promise<FileTargetLocation | undefined> {
  if (target.environmentId !== environmentId) return undefined;
  const core = await coreSessions.find(target.coreId, signal);
  if (!core) return undefined;
  const machine = core.machine;
  return machine
    ? { isRemoteMachine: true, machineId: machine.id, machineName: machine.name }
    : { isRemoteMachine: false };
}

export async function resolveActiveAgentTerminals(
  coreSessions: CoreSessions,
  agents: AgentProjection | undefined,
  root: ManagedFilesRoot,
  signal: AbortSignal,
): Promise<readonly ActiveAgentTerminal[]> {
  let sessions;
  try {
    sessions = await coreSessions.list(signal);
  } catch {
    return [];
  }
  if (signal.aborted) return [];

  const targetMachineId = root.resolved.isRemoteMachine ? root.resolved.machineId : undefined;
  const matchingSessions = sessions.filter((session) =>
    root.resolved.isRemoteMachine
      ? targetMachineId !== undefined &&
        (session.machine?.id === targetMachineId || session.coreId === targetMachineId)
      : !session.machine,
  );
  if (matchingSessions.length === 0) return [];

  const matchingCoreIds = new Set(matchingSessions.map((session) => session.coreId));
  const seenByKey = new Set<string>();
  const active: ActiveAgentTerminal[] = [];

  const projected = agents?.current();
  if (projected) {
    for (const entry of projected.inbox.entries) {
      if (!matchingCoreIds.has(entry.reference.coreId)) continue;
      const key = `${entry.reference.coreId}:${entry.reference.address}`;
      seenByKey.add(key);
      if (entry.state !== "working") continue;
      const cwd = entry.cwd ?? agents?.cwds(entry.reference.coreId).get(entry.reference.address);
      if (!cwd) continue;
      const name = entry.agent?.trim() || entry.title.trim() || null;
      active.push({
        id: key,
        cwd,
        name,
        ...(targetMachineId !== undefined ? { machineId: targetMachineId } : {}),
      });
    }
  }

  // Fallback for Bot-owned terminals (omitted from Inbox) and test environments without AgentProjection.
  for (const session of matchingSessions) {
    const directory = directoryShapeSchema.safeParse(session.directory);
    const terminals = directory.data?.terminals;
    if (!terminals) continue;
    for (const terminal of terminals) {
      if (!terminal.address) continue;
      const key = `${session.coreId}:${terminal.address}`;
      if (seenByKey.has(key)) continue;
      if (terminal.state === "finished") continue;
      if (terminal.status?.state !== "working") continue;
      const cwd = terminal.foreground?.cwd ?? terminal.cwd;
      if (!cwd) continue;
      const name =
        terminal.status.app?.trim() ||
        terminal.name?.trim() ||
        terminal.status.title?.trim() ||
        terminal.title?.trim() ||
        null;
      active.push({
        id: key,
        cwd,
        name,
        ...(targetMachineId !== undefined ? { machineId: targetMachineId } : {}),
      });
    }
  }

  return active;
}
