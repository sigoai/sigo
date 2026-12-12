import {
  launchedWithChat,
  scratchMetadataFromLabels,
  type DirectoryFreshness,
  type LocalCoreStatus,
} from "@sigo/environment/contract";
import {
  environmentName,
  type CoreGrid,
  type CoreObservationRoute,
  type CoreSession,
  type CoreSessions,
} from "@sigo/environment/server";
import { z } from "zod";

import {
  coreDirectorySchema,
  shownTitle,
  type TerminalDirectory,
  type TerminalReference,
} from "../contract.ts";
import { HERDR_SEEN_LABEL } from "../inbox.ts";
import type { ProgramResolver } from "../programs.ts";
import { loadProgramResolver } from "./program-table.ts";

export class TerminalUnavailable extends Error {}

/** Observation stream dropped while the terminal is still running (core connection or single-pane stream interrupted): callers treat this as a reconnectable disconnect rather than terminal termination. */
export class TerminalStreamLost extends Error {
  constructor() {
    super("Terminal observation stream interrupted");
    this.name = "TerminalStreamLost";
  }
}

/** Fields from core `terminal.list` records used by this layer; coreDirectorySchema drops all other fields. */
const coreTerminalSchema = z.object({
  address: z.string(),
  name: z.string().nullable().optional(),
  title: z.string().optional(),
  state: z.enum(["live", "finished"]),
  pid: z.number().int().positive().nullish(),
  cwd: z.string().max(4096).optional(),
  argv: z.array(z.string()).optional(),
  foreground: z
    .object({
      pid: z.number().int().positive().nullish(),
      cwd: z.string().max(4096).optional(),
      argv: z.array(z.string()).optional(),
    })
    .nullish(),
  status: z.object({ app: z.string().optional() }).nullish(),
  labels: z.record(z.string(), z.string()).optional(),
  exit_code: z.number().int().nullish(),
  finished_ms: z.number().int().nonnegative().nullish(),
});

const callerPaneSchema = z
  .array(
    z.object({
      address: z.string(),
      state: z.enum(["live", "finished"]),
      pid: z.number().int().positive().nullish(),
      created_ms: z.number().int().nonnegative().optional(),
      reported: z.boolean().default(false),
      foreground: z.object({ pid: z.number().int().positive().nullish() }).nullish(),
      status: z.object({ app: z.string().optional(), state: z.string().optional() }).nullish(),
    }),
  )
  .max(4096);

export interface CallerPane {
  readonly terminal: TerminalReference;
  readonly rootPid: number;
  readonly foregroundPid: number | null;
  readonly reported: boolean;
  readonly agent: string | null;
  readonly createdAt: number | null;
}

/** Read local core facts for guarded process attribution; no Machine target process IDs. */
export async function readCallerPanes(
  sessions: CoreSessions,
  environmentId: string,
  signal: AbortSignal,
): Promise<CallerPane[]> {
  const local = (await sessions.list(signal)).filter(
    (target) => target.socketPath && !target.machine,
  );
  if (!local.length) throw new Error("No local core is available.");
  const panes = await Promise.all(
    local.map(async (target) => {
      const directory = callerPaneSchema.parse(await target.readDirectory(signal));
      if (directory.some((item) => item.state === "live" && item.reported && !item.pid))
        throw new Error("Local Core is missing a reported pane process.");

      return directory.flatMap((item) =>
        item.state === "live" && item.pid
          ? [
              {
                terminal: { environmentId, coreId: target.coreId, address: item.address },
                rootPid: item.pid,
                foregroundPid: item.foreground?.pid ?? null,
                reported: item.reported,
                agent: item.status?.state ? (item.status.app ?? null) : null,
                createdAt: item.created_ms ?? null,
              },
            ]
          : [],
      );
    }),
  );
  return panes.flat();
}

const coreTerminalListSchema = z.object({
  terminals: z.array(coreTerminalSchema).optional(),
});

function projectCoreDirectory(
  { coreId, name, machine, status, directory }: CoreSession,
  programOf?: ProgramResolver,
) {
  const listed = coreTerminalListSchema.safeParse(directory);
  // Foreground process cwd is fresher than the launch directory; pane subtitles use it to find worktrees in repository projection.
  // Finished terminals include exit code and finish timestamp (for "Process exited · Code N" in panes); live terminals omit them.
  // Program resolution matches herdr-app: agent-reported app wins, then foreground process argv, then launch command.
  const terminals = listed.success
    ? listed.data.terminals?.map(
        ({ pid, foreground, argv, status, labels, exit_code, finished_ms, ...terminal }) => {
          const cwd = foreground?.cwd ?? terminal.cwd;
          const running = foreground?.argv?.length ? foreground.argv : (argv ?? []);
          const program = programOf?.(status?.app, running);
          const scratch = scratchMetadataFromLabels(labels, {
            state: terminal.state,
            pid,
            argv,
            foreground,
            program,
          });
          return Object.assign(
            terminal,
            terminal.title !== undefined ? { title: shownTitle(terminal.title) } : {},
            cwd ? { cwd } : {},
            program ? { program } : {},
            launchedWithChat(labels) ? { chatHook: true } : {},
            scratch ? { scratch } : {},
            terminal.state === "finished" ? { exitCode: exit_code ?? null } : {},
            terminal.state === "finished" && finished_ms != null ? { finishedAt: finished_ms } : {},
          );
        },
      )
    : undefined;
  const targetStatus = machine?.targetStatus;
  const machineFreshness =
    targetStatus?.freshness ?? (machine && machine.state !== "connected" ? "stale" : undefined);
  return coreDirectorySchema.parse({
    coreId,
    name,
    ...(machine && {
      machine: {
        id: machine.id,
        name: machine.name,
        state: targetStatus?.state === "identity_mismatch" ? "identity_mismatch" : machine.state,
        ...(targetStatus?.rawState !== undefined && { rawState: targetStatus.rawState }),
        since: targetStatus?.since ?? machine.since_ms,
        why: targetStatus?.why ?? machine.why,
        host: targetStatus?.host ?? machine.host,
        version: targetStatus?.version ?? machine.version,
        ...(targetStatus?.generation !== undefined && { generation: targetStatus.generation }),
        ...(targetStatus?.lastSyncedAt !== undefined && {
          lastSyncedAt: targetStatus.lastSyncedAt,
        }),
        ...(targetStatus?.expectedId !== undefined && { expectedId: targetStatus.expectedId }),
        ...(targetStatus?.actualId !== undefined && { actualId: targetStatus.actualId }),
      },
    }),
    ...((machineFreshness ?? status?.freshness) && {
      freshness: machineFreshness ?? status?.freshness,
    }),
    terminals,
  });
}

function aggregateCoreStatus(sessions: readonly CoreSession[]): {
  freshness?: DirectoryFreshness;
  coreStatus?: LocalCoreStatus;
} {
  const localStatuses = sessions.flatMap((session) =>
    !session.machine && session.status ? [session.status] : [],
  );
  if (localStatuses.length === 0) return {};
  const stale = localStatuses.find((status) => status.freshness === "stale");
  const syncing = localStatuses.find((status) => status.freshness === "syncing");
  const chosen = stale ?? syncing ?? localStatuses[0];
  if (!chosen) return {};
  const freshness: DirectoryFreshness = stale ? "stale" : syncing ? "syncing" : "fresh";
  return {
    freshness,
    coreStatus: { ...chosen, freshness },
  };
}

export async function listTerminals(
  coreSessions: CoreSessions,
  environmentId: string,
  signal?: AbortSignal,
  options?: { refresh?: boolean },
): Promise<TerminalDirectory> {
  const [sessions, programOf] = await Promise.all([
    coreSessions.list(signal, {
      finished: true,
      ...(options?.refresh && { refresh: true }),
    }),
    loadProgramResolver(),
  ]);
  const summary = aggregateCoreStatus(sessions);
  return {
    environmentId,
    name: environmentName(),
    ...summary,
    cores: sessions.map((session) => projectCoreDirectory(session, programOf)),
  };
}

const liveTerminalStateSchema = z.object({ state: z.enum(["live", "finished"]) });

/** The core retains a text projection of a finished screen, including terminals never attached. */
export async function readFinishedTerminalScreen(
  coreSessions: CoreSessions,
  environmentId: string,
  reference: TerminalReference,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (reference.environmentId !== environmentId) return;
  const core = await coreSessions.find(reference.coreId, signal);
  if (!core) return;
  const facts = liveTerminalStateSchema.safeParse(await core.terminal(reference.address, signal));
  if (!facts.success || facts.data.state !== "finished") return;
  return core.screen(reference.address, signal, 0);
}

export async function findLiveTerminal(
  coreSessions: CoreSessions,
  environmentId: string,
  reference: TerminalReference,
  signal: AbortSignal,
): Promise<CoreSession> {
  if (reference.environmentId !== environmentId) throw new TerminalUnavailable();
  const core = await coreSessions.find(reference.coreId, signal);
  if (!core) throw new TerminalUnavailable();
  // Refuse attachment immediately when a machine target is offline or permanently identity-mismatched; never connect to a replacement core at the same address.
  if (
    core.machine &&
    (core.machine.state !== "connected" || core.machine.targetStatus?.state === "identity_mismatch")
  ) {
    throw new TerminalUnavailable();
  }
  const { terminals } = projectCoreDirectory(core);
  const candidate = terminals.find(({ address }) => address === reference.address);
  if (candidate?.state === "live") {
    // While the shared projection is still syncing, verify with core that the target is still live so a stale projection cannot admit ended or deleted terminals.
    if (core.status && core.status.freshness !== "fresh") {
      const facts = liveTerminalStateSchema.safeParse(
        await core.terminal(reference.address, signal),
      );
      if (facts.success && facts.data.state === "live") return core;
      throw new TerminalUnavailable();
    }
    return core;
  }
  if (candidate?.state === "finished" && (!core.status || core.status.freshness === "fresh")) {
    throw new TerminalUnavailable();
  }
  if (core.status) {
    // Shared projection may not yet have received events for a newly created terminal; single-terminal terminal.get verifies identity and latest state directly with core without triggering a full terminal.list.
    const facts = liveTerminalStateSchema.safeParse(await core.terminal(reference.address, signal));
    if (facts.success && facts.data.state === "live") return core;
  }
  throw new TerminalUnavailable();
}

/** Fields from `terminal.get` carried over when rerunning. */
const finishedTerminalSchema = z.object({
  state: z.enum(["live", "finished"]),
  argv: z.array(z.string()).min(1),
  cwd: z.string().nullish(),
  name: z.string().nullish(),
  labels: z.record(z.string(), z.string()).optional(),
  keep: z.boolean().optional(),
});

/**
 * Rerun a finished terminal on the same core with its original command, directory, name, and labels, returning the new terminal's address and core.
 * Throws `TerminalUnavailable` if the terminal is missing, still live, has no reusable command, or if `admit` rejects launching the new terminal.
 */
export async function rerunTerminal(
  coreSessions: CoreSessions,
  environmentId: string,
  reference: TerminalReference,
  signal: AbortSignal,
  admit: (core: CoreSession) => Promise<boolean> = async () => true,
): Promise<{ core: CoreSession; address: string }> {
  if (reference.environmentId !== environmentId) throw new TerminalUnavailable();
  const core = await coreSessions.find(reference.coreId, signal);
  if (!core) throw new TerminalUnavailable();
  const facts = finishedTerminalSchema.safeParse(await core.terminal(reference.address, signal));
  if (!facts.success || facts.data.state !== "finished") throw new TerminalUnavailable();
  if (!(await admit(core))) throw new TerminalUnavailable();
  const { argv, cwd, name, labels, keep } = facts.data;
  const address = await core.run(
    {
      argv,
      cwd: cwd ?? null,
      name: name ?? null,
      labels: { ...labels, [HERDR_SEEN_LABEL]: "0" },
      keep: keep ?? false,
    },
    signal,
  );
  return { core, address };
}

export async function* observeTerminal(
  coreSessions: CoreSessions,
  environmentId: string,
  reference: TerminalReference,
  signal: AbortSignal,
  onRoute?: (route: CoreObservationRoute) => void,
  options?: Parameters<CoreSession["observe"]>[3],
): ReturnType<CoreSession["observe"]> {
  const core = await findLiveTerminal(coreSessions, environmentId, reference, signal);
  let attached = false;
  for await (const event of core.observe(reference.address, signal, onRoute, options)) {
    attached = true;
    yield event;
  }
  if (!attached) throw new TerminalUnavailable();
  await throwIfStillLive(core, reference.address, signal);
}

/**
 * A channel ended without the terminal finishing (closed on the core side, SIGO-262): if still live, report stream loss so the pane shows
 * disconnect/reconnect rather than "terminal link invalid".
 */
async function throwIfStillLive(core: CoreSession, address: string, signal: AbortSignal) {
  if (signal.aborted) return;
  const facts = liveTerminalStateSchema.safeParse(
    await core.terminal(address, signal).catch(() => undefined),
  );
  if (facts.success && facts.data.state === "live") throw new TerminalStreamLost();
}

/**
 * Open an active channel sized to `grid` on a live terminal (ADR-0049 decision 8): its screen output replaces the
 * observe channel while a lease is held. Its `events` end like `observeTerminal`: done when the terminal finished,
 * `TerminalStreamLost` when the channel closed while the terminal is still live.
 */
export async function openActiveTerminal(
  coreSessions: CoreSessions,
  environmentId: string,
  reference: TerminalReference,
  grid: CoreGrid,
  signal: AbortSignal,
  onRoute?: (route: CoreObservationRoute) => void,
  history?: number,
): Promise<Awaited<ReturnType<CoreSession["openActive"]>>> {
  const core = await findLiveTerminal(coreSessions, environmentId, reference, signal);
  const opened = await core.openActive(
    reference.address,
    grid,
    signal,
    onRoute,
    history === undefined ? {} : { history },
  );
  async function* events(): ReturnType<CoreSession["observe"]> {
    yield* opened.events;
    await throwIfStillLive(core, reference.address, signal);
  }
  return { send: opened.send, events: events() };
}

/**
 * Last few non-empty lines of the terminal screen (with trailing whitespace trimmed) for notification context; returns an empty array if the terminal is gone.
 */
export async function readTerminalTail(
  coreSessions: CoreSessions,
  environmentId: string,
  reference: TerminalReference,
  count: number,
  signal: AbortSignal,
): Promise<string[]> {
  if (reference.environmentId !== environmentId || count <= 0) return [];
  const core = await coreSessions.find(reference.coreId, signal);
  const text = await core?.screen(reference.address, signal);
  if (!text) return [];
  return text
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .slice(-count);
}

const DEFAULT_PREVIEW_LINES = 24;
const MAX_PREVIEW_TEXT_CHARS = 4096;

/** Trim empty trailing lines and cap length for lightweight pane-map thumbnail rendering. */
function trimPreviewScreen(text: string, maxLines: number): string {
  const lines = text.split("\n").map((line) => line.trimEnd());
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  while (lines.length > 0 && lines[0] === "") lines.shift();
  const sliced = lines.slice(-maxLines).join("\n");
  return sliced.length > MAX_PREVIEW_TEXT_CHARS ? sliced.slice(-MAX_PREVIEW_TEXT_CHARS) : sliced;
}

/**
 * Batch read-only terminal screen previews for Space detail / pane map thumbnails (decision 0061).
 * Reads plain screen text without attaching a PTY stream or taking control; unavailable panes are omitted.
 */
export async function readTerminalPreviews(
  coreSessions: CoreSessions,
  environmentId: string,
  references: readonly TerminalReference[],
  signal: AbortSignal,
  lines: number = DEFAULT_PREVIEW_LINES,
): Promise<Record<string, string>> {
  const previews: Record<string, string> = {};
  const unique = new Map<string, TerminalReference>();
  for (const reference of references) {
    if (reference.environmentId !== environmentId) continue;
    unique.set(`${reference.coreId}:${reference.address}`, reference);
  }
  await Promise.all(
    [...unique.entries()].map(async ([key, reference]) => {
      try {
        const core = await coreSessions.find(reference.coreId, signal);
        if (!core) return;
        const text = await core.screen(reference.address, signal, 0);
        if (text === undefined) return;
        previews[key] = trimPreviewScreen(text, lines);
      } catch {
        // Skip individually unreachable or ended terminals so other panes in the tab still render thumbnails.
      }
    }),
  );
  return previews;
}
