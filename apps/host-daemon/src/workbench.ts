import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, stat } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { join, posix } from "node:path";

import { codexChatHookArgs } from "@sigo/conversations/server";
import {
  ENVIRONMENT_STREAM_PATH,
  WORKTREE_CATALOG_PATH,
  WORKTREE_ENTER_PATH,
  worktreeCatalogRequestSchema,
  worktreeEnterRequestSchema,
  type RepositoryProjection,
} from "@sigo/environment/contract";
import {
  isWriteOutcomeUnknown,
  CoreRpcError,
  type CoreMachineTarget,
  type CoreSession,
  type CoreSessions,
  type WorktreeCatalogTarget,
} from "@sigo/environment/server";
import { createLocalWorktreeSource, createMachineWorktreeSource } from "@sigo/files/server";
import {
  AGENT_AVAILABILITY_PATH,
  agentAvailabilityTargetSchema,
  isUnsupportedIntent,
  layoutEditSchema,
  layoutIds,
  layoutStreamEventSchema,
  layoutTargetSchema,
  layoutWatchTargetSchema,
  spacePlace,
  spacePlaces,
  type AgentAvailability,
  type AgentPreset,
  type LayoutSnapshot,
  type LayoutReleaseFailure,
  type LayoutSpace,
  type VersionedLayout,
  type WorktreeReceipt,
} from "@sigo/layout/contract";
import {
  closingTerminals,
  createTerminal,
  editLayout,
  HERDR_SPACE_LABEL,
  HERDR_TAB_LABEL,
  layoutShowsTerminal,
  readLayout,
  targetLoginArgv,
  TERMINAL_NAME_LABEL,
  type TerminalLauncher,
  type WorktreeRejection,
} from "@sigo/layout/server";
import {
  AGENT_LIMIT_AGENTS,
  AGENT_LIMITS_PATH,
  CLAUDE_SETTINGS_SCRIPT,
  agentLimitsRequestSchema,
  claudeArgsFromSettings,
} from "@sigo/model-access/contract";
import {
  probeHostRuntimes,
  type HostRuntime,
  type HostRuntimeId,
  type LoginShellPort,
} from "@sigo/model-access/server";
import type { InboxSource } from "@sigo/notifications/server";
import { topicRequestSchema } from "@sigo/relay/contract";
import {
  CHAT_BRIDGE_LABEL,
  CODEX_CHAT_LABEL,
  diffInbox,
  type InboxCursor,
  FINISHED_TERMINAL_SCREEN_PATH,
  finishedTerminalScreenSchema,
  SCRATCH_REMOVE_PATH,
  SCRATCH_SUMMON_PATH,
  scratchReferenceRequestSchema,
  scratchSummonRequestSchema,
  TERMINAL_PREVIEWS_PATH,
  terminalPreviewsRequestSchema,
  terminalPreviewsResponseSchema,
  terminalReferenceSchema,
  type ControlHolder,
  type ScratchRemoveReceipt,
  type ScratchSummonReceipt,
  type ScratchSummonTarget,
  type TerminalRerunReceipt,
} from "@sigo/terminals/contract";
import {
  listTerminals,
  readFinishedTerminalScreen,
  readTerminalPreviews,
  ScratchTerminals,
  type TerminalControl,
  TerminalUnavailable,
} from "@sigo/terminals/server";
import { z } from "zod";

import type { MaybeAsync } from "./access-authority.ts";
import type { AgentLimitsReader } from "./agent-limits.ts";
import {
  CLI_WORKBENCH_CATALOG_PATH,
  CLI_WORKBENCH_SCREEN_PATH,
  cliWorkbenchOperationSchema,
} from "./cli-workbench-contract.ts";
import { readCliWorkbench } from "./cli-workbench.ts";
import { handleEnvironmentStream } from "./environment-stream.ts";
import { InboxReplay } from "./inbox-replay.ts";
import type { LayoutSubscription, LayoutWatchHub } from "./layout-watch.ts";
import {
  authorizeFilePaneTarget,
  isValidAbsoluteFilePath,
  parentDirectoryOfFile,
  resolveSpaceCwd,
} from "./root-target.ts";
import type { TerminalReruns } from "./terminal-rerun.ts";

export { TerminalReruns } from "./terminal-rerun.ts";

// Workbench API (terminal directory, layout, new terminal, rerun, Inbox stream, and marks; terminal screen and input
// travel over the data channel per ADR-0028): input is a request with a parsed path, output is a Web `Response`
// with `ReadableStream` for streaming replies. Host daemon's HTTP server writes it back to Node responses, and the
// Desktop main process returns it directly inside the custom protocol handler without going through the local listener (ADR-0011).

export const MAX_WORKBENCH_BODY_BYTES = 4096;

/** Workbench request: method, path (path only, without query string), and lazily read JSON body. */
export interface WorkbenchRequest {
  method: string;
  path: string;
  /** JSON-parsed request body; undefined if content type is not `application/json`, size exceeds limit, or parsing fails. */
  json: () => Promise<unknown>;
  /** Caller disconnected (client closed connection); streams can stop before the first event. */
  signal?: AbortSignal;
}

/** Parse request body bytes per workbench rules: accepts `application/json` only, returns undefined on overflow or invalid JSON. */
export function parseWorkbenchJson(
  contentType: string | null | undefined,
  body: Uint8Array,
): unknown {
  if (contentType?.split(";")[0] !== "application/json") return undefined;
  if (body.byteLength > MAX_WORKBENCH_BODY_BYTES) return undefined;
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    return undefined;
  }
}

function send(status: number, payload: object, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

function reject(status: number, error: string, headers?: Record<string, string>): Response {
  return send(status, { error }, headers);
}

import { streamLayoutTopic } from "./layout-topic.ts";
import { streamTerminalPreviews } from "./terminal-preview-topic.ts";

const STREAM_HEADERS = {
  "Content-Type": "application/x-ndjson",
  "Cache-Control": "no-store, no-transform",
  "X-Accel-Buffering": "no",
} as const;

const encoder = new TextEncoder();

function ndjson(event: object): Uint8Array {
  return encoder.encode(JSON.stringify(event) + "\n");
}

/** Snapshot event for the layout stream: includes layout, non-Git places, and home directory; repository projection refreshes on the next full read. */
function layoutEvent(
  snapshot: VersionedLayout,
  places: Record<string, string> | undefined,
  coreId?: string,
): Uint8Array {
  return ndjson(
    layoutStreamEventSchema.parse({
      kind: "snapshot",
      ...(coreId !== undefined && { coreId }),
      snapshot,
      ...(places && { places }),
      home: homedir(),
    }),
  );
}

/** Stream buffer high-water mark, matching Node writable streams: pauses above this until the consumer drains. */
const STREAM_HIGH_WATER_BYTES = 16 * 1024;

/** Queued bytes not yet read by the consumer. */
function backlog(sink: ReadableStreamDefaultController<Uint8Array>): number {
  return STREAM_HIGH_WATER_BYTES - (sink.desiredSize ?? 0);
}

/** Repository projection for a target: uses `RepositoryProjector` locally and remote execution for `hc machine` (SIGO-200). */
export interface RepositoryProjectionService {
  worktreeTarget?(signal?: AbortSignal): WorktreeCatalogTarget;
  project(
    places: readonly string[],
    signal?: AbortSignal,
  ): Promise<RepositoryProjection | undefined>;
  addWorktree(
    base: string,
    request: { name: string; branch: string },
    signal?: AbortSignal,
  ): Promise<{ kind: "added"; path: string } | { kind: "rejected"; reason: WorktreeRejection }>;
}

/** Workbench target: local core or `hc machine` remote; repository projection chooses where to run based on this. */
export interface WorkbenchTarget {
  coreId: string;
  machine?: CoreMachineTarget | undefined;
}

/** Repository projection source: selects projector per target, plus foreground cwds of terminals on that core (`address -> cwd`). */
export interface WorkbenchRepositories {
  subscribe?(listener: () => void): () => void;
  cwds: (coreId: string) => ReadonlyMap<string, string>;
  projectorFor: (target: WorkbenchTarget) => RepositoryProjectionService;
}

export interface WorkbenchOptions {
  coreSessions: CoreSessions;
  terminalControl: TerminalControl;
  environmentId: string;
  /** Reruns exited programs; shared across requests so concurrent requests for the same terminal coalesce. */
  reruns: TerminalReruns;
  /** Per-root Scratch terminal coordinator; shared across requests so concurrent summons for the same root coalesce. */
  scratches?: ScratchTerminals;
  /** When provided, attaches per-Space repository projections to layout read replies (ADR-0009); wired by both Desktop main process and Host daemon. */
  repositories?: WorkbenchRepositories;
  /** Shared hub pushing layout updates once per core; `/api/layout/watch` returns 501 when absent. */
  layoutWatches?: LayoutWatchHub;
  /** Reports success or failure of each terminal directory read (used by Host daemon connection logs), with live terminal count on success. */
  onDirectoryRead?: (result: { live: number } | { error: unknown }) => void;
  /** Folder the Codex Chat hook reports into (ADR-0012); omitted, Codex launches without Chat. */
  codexReports?: string;
  /** Runs the Chat bridge (`sigo chat`) and the folder it listens in (ADR-0012); omitted, Antigravity launches without Chat. */
  chatBridge?: { readonly command: readonly string[]; readonly folder: string };
  /** Reads Agent limits on a core (ADR-0053); `AGENT_LIMITS_PATH` returns 501 when absent. */
  agentLimits?: AgentLimitsReader;
  /**
   * This computer's host runtime discovery, the one Bot settings read (ADR-0057). Absent, the Create menu probes this
   * computer's cores like a remote machine's, and Antigravity launches without Chat.
   */
  hostRuntimes?: LocalHostRuntimes;
}

/** This computer's host runtime discovery, shared by Bot settings, the Create menu, and the Chat bridge (ADR-0057). */
export interface LocalHostRuntimes {
  /** Run discovery again; undefined when the login shell fails. */
  refresh(): Promise<readonly HostRuntime[] | undefined>;
  /** The latest discovery result without probing, or undefined before one ran. */
  latest(): readonly HostRuntime[] | undefined;
  /** Absolute path of an agent from the latest discovery, if it found one. */
  executable(id: HostRuntimeId): string | undefined;
}

const PRESET_RUNTIMES: Record<AgentPreset, HostRuntimeId> = {
  claude: "claude-code",
  codex: "codex",
  opencode: "opencode",
  antigravity: "antigravity",
};

/** Create menu availability: an agent found is available, signed in or not, since its terminal is where it signs in. */
function availabilityOf(runtimes: readonly HostRuntime[]): AgentAvailability {
  const of = (preset: AgentPreset) => {
    const runtime = runtimes.find(({ id }) => id === PRESET_RUNTIMES[preset]);
    return runtime && runtime.status !== "not_found" ? "available" : "missing";
  };
  return {
    claude: of("claude"),
    codex: of("codex"),
    opencode: of("opencode"),
    antigravity: of("antigravity"),
  };
}

/** A core's login shell over `machine.exec`, which a remote machine target runs on that machine. */
function coreLoginShell(core: Pick<CoreSession, "exec">, signal: AbortSignal): LoginShellPort {
  return {
    async run(command) {
      const result = await core
        .exec({ argv: targetLoginArgv(command), cwd: null, timeoutSeconds: 8 }, signal)
        .catch(() => undefined);
      if (!result || result.code !== 0 || result.timedOut || result.truncated) return undefined;
      return result.stdout.toString("utf8");
    },
  };
}

/** The Chat bridge's agent path: the latest discovery, or a new one when that found none. */
async function bridgeExecutable(hostRuntimes: LocalHostRuntimes): Promise<string | undefined> {
  const known = hostRuntimes.executable("antigravity");
  if (known) return known;
  const runtimes = await hostRuntimes.refresh();
  return runtimes?.find(({ id }) => id === "antigravity")?.executablePath;
}

/**
 * Launches agents from the create menu with a Chat source (ADR-0012), on this computer only, since Chat reads local
 * files and sockets: Codex with the hook that names its conversation, labelled with the token the hook reports under;
 * Antigravity as the Chat bridge (`sigo chat agy`), which drives `agy acp` and serves the conversation itself.
 * shortcut: Codex report files stay after Codex exits (a few hundred bytes each); sweep old ones if the folder grows.
 */
function withAgentChat(
  launcher: TerminalLauncher,
  {
    codexReports: reports,
    chatBridge,
    hostRuntimes,
  }: Pick<WorkbenchOptions, "codexReports" | "chatBridge" | "hostRuntimes">,
  machine: unknown,
): TerminalLauncher {
  if (machine) return launcher;
  return {
    ...launcher,
    async agentLaunch(preset, cwd) {
      // The bridge starts agy by the path discovery found, never by command name; not found, agy launches plain.
      const executable =
        preset === "antigravity" && chatBridge && hostRuntimes
          ? await bridgeExecutable(hostRuntimes)
          : undefined;
      if (chatBridge && executable) {
        // A new id per terminal: the bridge records its conversation under it, and reopens it when the terminal's
        // command runs again (a rerun or a restore).
        const program = [
          ...chatBridge.command,
          "agy",
          "--executable",
          executable,
          "--bridges",
          chatBridge.folder,
          "--conversation",
          randomUUID(),
        ];
        return { program, args: [], labels: { [CHAT_BRIDGE_LABEL]: "agy" } };
      }
      if (preset !== "codex") return launcher.agentLaunch?.(preset, cwd);
      if (!reports) return undefined;
      const token = randomUUID();
      const args = codexChatHookArgs(join(reports, `${token}.json`));
      if (!args) return undefined;
      await mkdir(reports, { recursive: true, mode: 0o700 });
      return { args, labels: { [CODEX_CHAT_LABEL]: token } };
    },
  };
}

/** Environment user's login shell and home directory: new terminals wrap `[shell, "-l", "-c", command]`, and repo-less Spaces open in home. */
function loginShell(): string {
  try {
    const { shell } = userInfo();
    if (shell) return shell;
  } catch {
    // Some system accounts have no passwd entry; fall back to environment variables.
  }
  return process.env.SHELL || "/bin/sh";
}

const coreCwd = z.string().min(1).max(4096).nullish();
const terminalCwdSchema = z.object({
  cwd: coreCwd,
  foreground: z.object({ cwd: coreCwd }).nullish(),
});

/**
 * Launch placement for new terminals on a core (ADR-0008): worktree identifiers normally come only from the
 * Space's repository projection; when opening a checkout that has no Space yet from the worktree entry point,
 * `space` is null and `worktree` is the target-machine checkout directory, which must be verified to exist as
 * a local directory and rejected instead of falling back to home if missing (SIGO-199 review K2).
 */
export function coreTerminalLauncher(
  core: Pick<CoreSession, "run" | "kill" | "terminal" | "machine">,
  repositories: WorkbenchRepositories | undefined,
  coreId: string,
  signal: AbortSignal,
  home: string = homedir(),
): TerminalLauncher {
  const machine = core.machine;
  /** Directory check on target machine: `stat` locally, or `test -d` over core for `hc machine`. */
  async function directory(path: string): Promise<boolean> {
    if (!machine) {
      try {
        return (await stat(path)).isDirectory();
      } catch {
        return false;
      }
    }
    try {
      const result = await machine.exec(
        { argv: ["test", "-d", path], timeoutSeconds: 5 },
        AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      );
      return result.code === 0;
    } catch {
      return false;
    }
  }
  const target = { coreId, ...(machine && { machine }) };
  const projector = repositories ? repositories.projectorFor(target) : undefined;
  /** Default placement when no directory is available: login user's home for local core, or delegated to remote core (which knows its own home). */
  const fallback = machine ? null : home;
  return {
    async cwd(space, worktree) {
      if (!space) {
        if (worktree === null) return fallback;
        return (await directory(worktree)) ? worktree : undefined;
      }
      const projection = projector
        ? (await projectSpaceRepositories(repositories!, target, { spaces: [space] }, signal))
            .repositories[space.id]
        : undefined;
      if (!projection) return worktree === null ? fallback : undefined;
      return projection.worktrees.find(({ path }) => path === worktree)?.path;
    },
    // "+" carries the focused terminal's actual cwd on the target machine: still verify it is a directory on that machine, falling back to home if unavailable.
    async folder(path) {
      return (await directory(path)) ? path : undefined;
    },
    async terminalCwd(address) {
      const facts = terminalCwdSchema.safeParse(
        await core.terminal(address, signal).catch(() => undefined),
      );
      const cwd = facts.data?.foreground?.cwd ?? facts.data?.cwd;
      return cwd && (await directory(cwd)) ? cwd : undefined;
    },
    async spaceCwd(space) {
      if (repositories) {
        const projected = await projectSpaceRepositories(
          repositories,
          target,
          { spaces: [space] },
          signal,
        );
        const checkout = projected.repositories[space.id]?.checkout.path;
        if (checkout && (await directory(checkout))) return checkout;
        const place = projected.places[space.id];
        if (place && (await directory(place))) return place;
      }
      const folder = typeof space.folder === "string" ? space.folder.trim() : "";
      return folder && (await directory(folder)) ? folder : undefined;
    },
    async homeDirectory() {
      if (!machine) return home;
      const result = await machine
        .exec(
          { argv: ["printenv", "HOME"], timeoutSeconds: 5 },
          AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        )
        .catch(() => undefined);
      const path = result?.stdout.toString("utf8").trimEnd();
      return result?.code === 0 && path && posix.isAbsolute(path) ? path : undefined;
    },
    // Claude Code gets Sigo's status line for its Agent limits, wrapping the person's own (ADR-0053).
    async agentLaunch(preset, cwd) {
      if (preset !== "claude") return undefined;
      const script = ["-c", CLAUDE_SETTINGS_SCRIPT, "sh", cwd ?? ""];
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
      const stdout = machine
        ? await machine
            .exec({ argv: ["/bin/sh", ...script], timeoutSeconds: 5 }, deadline)
            .then((result) => (result.code === 0 ? result.stdout.toString("utf8") : undefined))
            .catch(() => undefined)
        : await new Promise<string | undefined>((resolve) => {
            execFile("/bin/sh", script, { signal: deadline }, (error, output) =>
              resolve(error ? undefined : output),
            );
          });
      const args = stdout === undefined ? undefined : claudeArgsFromSettings(stdout);
      return args && { args, labels: {} };
    },
    async addWorktree(base, request) {
      if (!projector) return { rejected: "failed" };
      const added = await projector.addWorktree(base, request, signal);
      return added.kind === "added" ? { cwd: added.path } : { rejected: added.reason };
    },
    async run({ argv, cwd, fallbackCwd, targetLoginShell, labels }) {
      const address = await core.run(
        {
          // Empty argv asks the target core to choose its own login shell.
          argv: machine && targetLoginShell ? [] : argv,
          cwd,
          name: null,
          labels,
          keep: false,
          ...(fallbackCwd !== undefined && { fallbackCwd }),
        },
        signal,
      );
      // Record the actual launch directory (`terminal.get`'s `cwd`) in the Space's `folder`; fall back to the requested directory if facts cannot be read.
      const facts = await core.terminal(address, signal).catch(() => undefined);
      const actual =
        typeof facts === "object" &&
        facts !== null &&
        "cwd" in facts &&
        typeof facts.cwd === "string"
          ? facts.cwd
          : cwd;
      return { address, cwd: actual };
    },
    // Reclaim must finish even after the caller request aborts (device disconnect, session expiry); do not reuse the request signal.
    kill: (address) => core.kill(address, AbortSignal.timeout(RECLAIM_TIMEOUT_MS)),
  };
}

/** Timeout waiting on core when reclaiming a terminal that failed to enter the layout; independent of request lifetime. */
const RECLAIM_TIMEOUT_MS = 10_000;

/** Timeout for post-close terminal cleanup: ending or clearing labels must not stall the layout receipt. */
const CLOSE_TIMEOUT_MS = 10_000;

/**
 * Per-Space repository projections and primary terminal places, indexed by Space ID; repo-less Spaces appear
 * only in `places`. Each Space picks the first terminal with a cwd as its place, or falls back to the Space's
 * `folder` (SIGO-198, matching Herdr App's `place`); Panes no longer vote, so linked-worktree Spaces group
 * separately from the main checkout. Display names use the same `places` (SIGO-195).
 * Spaces with no available place go into `pending`: the terminal may have exited or the directory may be
 * temporarily unreadable rather than outside Git, so the client avoids persisting this round's grouping to
 * shared order (SIGO-198 review J4).
 */
export async function projectSpaceRepositories(
  source: WorkbenchRepositories,
  target: WorkbenchTarget,
  document: LayoutSnapshot | null,
  signal?: AbortSignal,
): Promise<{
  repositories: Record<string, RepositoryProjection>;
  places: Record<string, string>;
  pending: string[];
}> {
  const terminals = source.cwds(target.coreId);
  const projector = source.projectorFor(target);
  // Compute each unique place once per round: remote targets go over SSH per place, so duplicate requests are wasteful (SIGO-195 review C7).
  const byPlace = new Map<string, ReturnType<typeof projector.project>>();
  const project = (place: string) => {
    let projection = byPlace.get(place);
    if (!projection) {
      projection = projector.project([place], signal);
      byPlace.set(place, projection);
    }
    return projection;
  };
  const entries = await Promise.all(
    (document?.spaces ?? []).map(async (space) => {
      const place = spacePlace(space, terminals);
      return [space.id, place, place ? await project(place) : undefined] as const;
    }),
  );
  const bySpace: Record<string, RepositoryProjection> = {};
  const places: Record<string, string> = {};
  const pending: string[] = [];
  for (const [spaceId, place, projection] of entries) {
    if (place) places[spaceId] = place;
    if (projection) bySpace[spaceId] = projection;
    else if (place === undefined) pending.push(spaceId);
  }
  return { repositories: bySpace, places, pending };
}

/** Stable error codes for worktree rejections on terminal creation; 409 is reserved for layout version conflicts (clients reload snapshot and retry on 409). */
const WORKTREE_REJECTIONS = {
  worktree: [400, "invalid_worktree"],
  "worktree-name": [400, "invalid_worktree_name"],
  "worktree-branch": [400, "invalid_branch"],
  "worktree-exists": [422, "worktree_exists"],
  "worktree-failed": [503, "worktree_failed"],
} as const satisfies Record<string, readonly [number, string]>;

export interface WorkbenchAccess {
  controlScopeId: string;
  /** Scope used only to read retained output for a trusted enrollment after a fresh Secure channel handshake. */
  outputReplayScope?: string;
  relay?: boolean;
  /**
   * Whether terminals in this Environment may be controlled. Terminal creation and takeover share this check (ADR-0008: permission equals takeover).
   */
  mayControl: () => boolean;
  /** Holder displayed to other observers when this caller takes control. */
  holder: () => ControlHolder;
  active: () => boolean;
  authorize: (
    purpose: "directory" | "layout-edit" | "layout-read" | "observe",
    body: unknown,
  ) => MaybeAsync<"invalid_request" | "invalid_proof" | undefined>;
  /** Watch this caller's lifecycle (session expiry, core switch, desktop window close): aborts `controller` on end; returns unsubscribe. */
  watch: (controller: AbortController) => () => void;
}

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

async function cliWorkbench(
  request: WorkbenchRequest,
  { coreSessions, environmentId }: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  const catalog = request.path === CLI_WORKBENCH_CATALOG_PATH;
  if (await access.authorize(catalog ? "layout-read" : "observe", body))
    return reject(403, "invalid_proof");
  const operation = cliWorkbenchOperationSchema.safeParse(
    catalog
      ? { kind: "catalog" }
      : {
          kind: "screen",
          reference:
            typeof body === "object" && body && "reference" in body ? body.reference : undefined,
        },
  );
  if (!operation.success) return reject(400, "invalid_request");
  const controller = new AbortController();
  const unwatch = access.watch(controller);
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(10_000),
    ...(request.signal ? [request.signal] : []),
  ]);
  try {
    const result = await readCliWorkbench(
      coreSessions,
      environmentId,
      operation.data,
      signal,
      false,
    );
    if (!access.active() || controller.signal.aborted) return reject(401, "session_required");
    return send(200, result);
  } catch {
    if (!access.active() || controller.signal.aborted) return reject(401, "session_required");
    return reject(503, "core_unavailable");
  } finally {
    unwatch();
  }
}

async function finishedScreen(
  request: WorkbenchRequest,
  { coreSessions, environmentId }: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  if (await access.authorize("observe", body)) return reject(403, "invalid_proof");
  const reference = terminalReferenceSchema.safeParse(
    typeof body === "object" && body && "reference" in body ? body.reference : undefined,
  );
  if (!reference.success) return reject(400, "invalid_request");
  const controller = new AbortController();
  const unwatch = access.watch(controller);
  const signal = request.signal
    ? AbortSignal.any([request.signal, controller.signal])
    : controller.signal;
  try {
    const text = await readFinishedTerminalScreen(
      coreSessions,
      environmentId,
      reference.data,
      signal,
    );
    if (!access.active() || controller.signal.aborted) return reject(401, "session_required");
    if (text === undefined) return reject(404, "terminal_unavailable");
    return send(200, finishedTerminalScreenSchema.parse({ text }));
  } catch (error) {
    if (!access.active() || controller.signal.aborted) return reject(401, "session_required");
    if (error instanceof CoreRpcError && error.kind === "not_found")
      return reject(404, "terminal_unavailable");
    return reject(503, "core_unavailable");
  } finally {
    unwatch();
  }
}

async function terminalPreviews(
  request: WorkbenchRequest,
  options: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  if (access.authorize("observe", body)) return reject(403, "invalid_proof");
  const parsed = terminalPreviewsRequestSchema.safeParse(body);
  if (!parsed.success) return reject(400, "invalid_request");
  if (typeof body === "object" && body !== null && "subscription" in body) {
    const topic = topicRequestSchema.safeParse(body);
    if (!topic.success) return reject(400, "invalid_request");
    return streamTerminalPreviews(options, parsed.data, access, request.signal, topic.data.cursor);
  }
  const { coreSessions, environmentId } = options;
  const controller = new AbortController();
  const unwatch = access.watch(controller);
  const signal = request.signal
    ? AbortSignal.any([request.signal, controller.signal])
    : controller.signal;
  try {
    const previews = await readTerminalPreviews(
      coreSessions,
      environmentId,
      parsed.data.references,
      signal,
      parsed.data.lines,
    );
    if (!access.active() || controller.signal.aborted) return reject(401, "session_required");
    return send(200, terminalPreviewsResponseSchema.parse({ previews }));
  } finally {
    unwatch();
  }
}

async function listDirectory(
  request: WorkbenchRequest,
  { coreSessions, environmentId, onDirectoryRead }: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  if (await access.authorize("directory", body)) return reject(403, "invalid_proof");
  const refresh =
    typeof body === "object" && body !== null && "refresh" in body && body.refresh === true;
  let directory: Awaited<ReturnType<typeof listTerminals>>;
  try {
    directory = await listTerminals(coreSessions, environmentId, request.signal, {
      ...(refresh && { refresh: true }),
    });
  } catch (error: unknown) {
    onDirectoryRead?.({ error });
    return reject(503, "core_unavailable");
  }
  // Directory includes exited terminals (Panes display exit codes); connection logs count live ones only.
  onDirectoryRead?.({
    live: directory.cores.reduce(
      (sum, core) => sum + core.terminals.filter(({ state }) => state === "live").length,
      0,
    ),
  });
  if (!access.active()) return reject(401, "session_required");
  return send(200, directory);
}

async function agentAvailability(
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
const BACKGROUND_DISCOVERY_INTERVAL_MS = 30_000;
const backgroundDiscoveryAt = new WeakMap<LocalHostRuntimes, number>();

function refreshInBackground(hostRuntimes: LocalHostRuntimes): void {
  const last = backgroundDiscoveryAt.get(hostRuntimes);
  const now = Date.now();
  if (last !== undefined && now - last < BACKGROUND_DISCOVERY_INTERVAL_MS) return;
  backgroundDiscoveryAt.set(hostRuntimes, now);
  // Best-effort: the next opening reads whatever this probe stored.
  void hostRuntimes.refresh().catch(() => undefined);
}

/** Last availability each core answered with, so a slow remote machine does not show no agents. */
const availabilityByCore = new WeakMap<CoreSessions, Map<string, AgentAvailability>>();

function rememberedAvailability(coreSessions: CoreSessions): Map<string, AgentAvailability> {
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

async function agentLimits(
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

async function layout(
  request: WorkbenchRequest,
  options: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  const editing = request.path === "/api/layout/edit";
  const purpose = editing ? "layout-edit" : "layout-read";
  if (await access.authorize(purpose, body)) return reject(403, "invalid_proof");
  const edit = editing ? layoutEditSchema.safeParse(body) : undefined;
  const target = edit ?? layoutTargetSchema.safeParse(body);
  if (edit && !edit.success && isUnsupportedIntent(body)) return reject(400, "unsupported_intent");
  if (!target.success) return reject(400, "invalid_request");

  const controller = new AbortController();
  const unwatch = access.watch(controller);
  try {
    const core = await options.coreSessions.find(target.data.coreId, controller.signal);
    if (!core) return reject(404, "core_unavailable");
    const documents = core.documents(controller.signal);
    if (!edit?.success) {
      const snapshot = await readLayout(documents);
      const projected =
        options.repositories &&
        (await projectSpaceRepositories(
          options.repositories,
          core,
          snapshot.value,
          controller.signal,
        ));
      if (!access.active()) return reject(401, "session_required");
      return send(
        200,
        projected
          ? {
              ...snapshot,
              repositories: projected.repositories,
              places: projected.places,
              // Display names render home directory as `~`, matching Herdr App's `folder_name`.
              home: homedir(),
              // Always include (even when empty) so the client clears pending places left from the prior read.
              pendingRepositories: projected.pending,
            }
          : snapshot,
      );
    }
    const { intent } = edit.data;
    // Closing a Pane or Tab: `end` terminates the terminals inside, while `keep` (default) leaves them running and clears shared labels so other clients do not re-attach them via stale labels.
    const closing =
      intent.kind === "close-pane" || intent.kind === "close-tab"
        ? (intent.disposition ?? "keep")
        : undefined;
    // Intents that terminate processes require control permission, same as creating a terminal (ADR-0008: permission equals takeover).
    if ((intent.kind === "create-terminal" || closing === "end") && !access.mayControl())
      return reject(403, "control_denied");
    let closedTerminals: string[] = [];
    if (closing) {
      const before = await readLayout(documents);
      if (before.version !== edit.data.version) return send(409, before);
      closedTerminals = closingTerminals(before.value, intent);
    }
    const result =
      intent.kind === "create-terminal"
        ? await createTerminal(
            documents,
            withAgentChat(
              coreTerminalLauncher(core, options.repositories, core.coreId, controller.signal),
              options,
              core.machine,
            ),
            loginShell(),
            { ...edit.data, intent },
          )
        : await editLayout(documents, edit.data);
    if (result.kind === "rejected") {
      if (!access.active()) return reject(401, "session_required");
      const [status, code] = WORKTREE_REJECTIONS[result.reason];
      return reject(status, code);
    }
    if (result.kind === "conflict") {
      if (!access.active()) return reject(401, "session_required");
      return send(409, result.snapshot);
    }
    // Run cleanup even if the caller disconnected, but only when the write actually advanced the document version.
    const releaseFailures =
      closing &&
      closedTerminals.length &&
      !result.obsolete &&
      result.snapshot.version > edit.data.version
        ? await releaseClosedTerminals(
            core,
            closedTerminals,
            closing,
            () => readLayout(documents),
            result.snapshot,
          )
        : [];
    // Pinning a Scratch terminal into the layout promotes it to an ordinary terminal atomically before responding (Decision 0113, SIGO-611).
    if (
      intent.kind === "split-pane" &&
      !result.obsolete &&
      result.snapshot.version > edit.data.version
    ) {
      await scratchCoordinator(options)
        .clearScratchLabel(core, intent.terminal, AbortSignal.timeout(CLOSE_TIMEOUT_MS))
        .catch(() => {
          // Non-fatal cleanup: the terminal is already pinned in the committed layout, so failing to clear its label should not fail the split response.
        });
    }
    if (!access.active()) return reject(401, "session_required");
    if (!result.obsolete) options.layoutWatches?.notify(core.coreId, result.snapshot);
    return send(200, {
      snapshot: result.snapshot,
      obsolete: result.obsolete,
      ...(result.createdTabId && { createdTabId: result.createdTabId }),
      ...(result.createdPaneId && { createdPaneId: result.createdPaneId }),
      ...(result.focusedPaneId && { focusedPaneId: result.focusedPaneId }),
      ...(releaseFailures.length && { releaseFailures }),
    });
  } catch (error) {
    // Write was sent but receipt was lost: prefer reporting `outcome_unknown` explicitly over 401/503 so callers do not mistakenly replay.
    if (isWriteOutcomeUnknown(error)) {
      return send(504, { error: "outcome_unknown", outcomeUnknown: true });
    }
    if (!access.active()) return reject(401, "session_required");
    return reject(503, "layout_unavailable");
  } finally {
    unwatch();
  }
}

const worktreeEntries = new WeakMap<CoreSessions, Map<string, Promise<unknown>>>();

/** Keep checkout creation and Space entry together across callers on the same target core. */
function enterInOrder(
  sessions: CoreSessions,
  coreId: string,
  enter: () => Promise<Response>,
): Promise<Response> {
  const queue = worktreeEntries.get(sessions) ?? new Map();
  worktreeEntries.set(sessions, queue);
  const before = queue.get(coreId) ?? Promise.resolve();
  const after = before.then(enter, enter);
  queue.set(coreId, after);
  return after.finally(() => {
    if (queue.get(coreId) === after) queue.delete(coreId);
  });
}

type WorktreeTarget = {
  core: CoreSession;
  git: WorktreeCatalogTarget;
  repositories: WorkbenchRepositories;
  signal: AbortSignal;
};

function worktreeSpaceLookup({ core, git, repositories, signal }: WorktreeTarget, spaceId: string) {
  const place = (space: LayoutSpace) => spacePlace(space, repositories.cwds(core.coreId));
  const sourceSpace = (snapshot: VersionedLayout) =>
    snapshot.value?.spaces.find(({ id }) => id === spaceId);
  return {
    documents: core.documents(signal),
    sourceSpace,
    async sourceCheckout(snapshot: VersionedLayout) {
      const space = sourceSpace(snapshot);
      const cwd = space && place(space);
      if (!cwd) throw new Error("Space checkout unavailable.");
      return git.location(cwd);
    },
    async findSpaces(snapshot: VersionedLayout, commonDir: string, paths: Set<string>) {
      const spaces = new Map<string, LayoutSpace>();
      for (const space of snapshot.value?.spaces ?? []) {
        signal.throwIfAborted();
        const cwd = place(space);
        if (!cwd) continue;
        const location = await git.location(cwd).catch(() => undefined);
        if (
          location?.commonDir === commonDir &&
          paths.has(location.checkout) &&
          !spaces.has(location.checkout)
        )
          spaces.set(location.checkout, space);
      }
      return spaces;
    },
  };
}

function worktreeAccessEnded(access: WorkbenchAccess, signal: AbortSignal) {
  return !access.active() || signal.aborted;
}

async function readWorktreeCatalog(
  target: WorktreeTarget,
  { source: expected, branch, spaceId }: z.infer<typeof worktreeCatalogRequestSchema>,
  access: WorkbenchAccess,
) {
  const { git, signal } = target;
  const spaces = worktreeSpaceLookup(target, spaceId);
  const snapshot = await readLayout(spaces.documents);
  const source = await spaces.sourceCheckout(snapshot);
  if (worktreeAccessEnded(access, signal)) return reject(401, "session_required");
  if (
    expected &&
    (!source || source.commonDir !== expected.commonDir || source.checkout !== expected.checkout)
  )
    return reject(422, "worktree_source_changed");
  if (!source) return send(200, { kind: "not-git" });
  const catalog = await git.catalog(source);
  const [intent, existing] = await Promise.all([
    branch ? git.branchIntent(catalog, branch) : undefined,
    // Preview calls only consume the intent.
    branch
      ? undefined
      : spaces.findSpaces(
          snapshot,
          source.commonDir,
          new Set(catalog.checkouts.map(({ path }) => path)),
        ),
  ]);
  if (worktreeAccessEnded(access, signal)) return reject(401, "session_required");
  return send(200, {
    ...catalog,
    kind: "repository",
    intent,
    checkouts: catalog.checkouts.map(({ branch, head, path }) => {
      const space = existing?.get(path);
      return {
        branch,
        head,
        path,
        space: space && { id: space.id, name: space.name?.trim() || posix.basename(path) },
      };
    }),
  });
}

const recoveryDirectorySchema = z.array(
  z.object({
    address: z.string().min(1),
    state: z.enum(["live", "finished"]),
    cwd: coreCwd,
    labels: z.record(z.string(), z.string()).optional(),
  }),
);

class WorktreeLaunchUncertain extends Error {}
class WorktreeControlDenied extends Error {}

async function recoverWorktreeTerminal(
  { core, signal }: WorktreeTarget,
  snapshot: VersionedLayout,
  id: string,
  cwd: string,
) {
  const directory = recoveryDirectorySchema.safeParse(
    await core.readDirectory(signal).catch(() => undefined),
  );
  if (!directory.success) throw new WorktreeLaunchUncertain();
  const { spaceId, tabId } = layoutIds({ id });
  const matches = directory.data.filter(
    ({ labels }) => labels?.[HERDR_SPACE_LABEL] === spaceId && labels[HERDR_TAB_LABEL] === tabId,
  );
  if (!matches.length) return undefined;
  const [match] = matches;
  if (
    matches.length !== 1 ||
    !match ||
    match.state !== "live" ||
    match.cwd !== cwd ||
    layoutShowsTerminal(snapshot.value, match.address)
  )
    throw new WorktreeLaunchUncertain();
  return { address: match.address, cwd };
}

// If a launch may still be in flight, an empty directory response cannot justify a second launch.
const uncertainWorktreeLaunches = new WeakMap<CoreSessions, Set<string>>();

async function enterWorktreeSpace(
  target: WorktreeTarget,
  { source, choice, spaceId }: z.infer<typeof worktreeEnterRequestSchema>,
  { coreSessions, layoutWatches }: WorkbenchOptions,
  access: WorkbenchAccess,
) {
  const { core, git, repositories, signal } = target;
  const spaces = worktreeSpaceLookup(target, spaceId);
  const { documents } = spaces;
  function admit() {
    signal.throwIfAborted();
    if (!access.active() || !access.mayControl()) throw new WorktreeControlDenied();
  }
  if (worktreeAccessEnded(access, signal)) return reject(401, "session_required");
  const current = await spaces.sourceCheckout(await readLayout(documents));
  if (current?.commonDir !== source.commonDir || current.checkout !== source.checkout)
    return reject(422, "worktree_source_changed");
  const catalog = await git.catalog(source);
  if (worktreeAccessEnded(access, signal)) return reject(401, "session_required");
  if (choice.kind === "branch" && choice.expected.kind !== "open" && !access.mayControl())
    return reject(403, "control_denied");
  const checkout =
    choice.kind === "branch"
      ? await git.forBranch(catalog, choice.branch, choice.expected, admit)
      : catalog.checkouts.some(({ path }) => path === choice.path)
        ? { path: choice.path }
        : { problem: "invalid_worktree" };
  if ("problem" in checkout) return reject(422, checkout.problem);

  const { path } = checkout;
  // Create and Open use the same placement IDs for a verified checkout on this core.
  const hash = createHash("sha256")
    .update(JSON.stringify([core.coreId, source.commonDir, path]))
    .digest("hex");
  const id = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  const uncertain = uncertainWorktreeLaunches.get(coreSessions) ?? new Set<string>();
  uncertainWorktreeLaunches.set(coreSessions, uncertain);
  const launcher = coreTerminalLauncher(core, repositories, core.coreId, signal);
  const receipt = (spaceId: string, snapshot: VersionedLayout) => {
    uncertain.delete(id);
    return send(200, { spaceId, checkout: path, snapshot } satisfies WorktreeReceipt);
  };
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (worktreeAccessEnded(access, signal)) return reject(401, "session_required");
    const snapshot = await readLayout(documents);
    const existing = (await spaces.findSpaces(snapshot, source.commonDir, new Set([path]))).get(
      path,
    );
    const verified = await git.verify(source, path);
    if (worktreeAccessEnded(access, signal)) return reject(401, "session_required");
    if (!verified) return reject(422, "invalid_worktree");
    const space = (path === source.checkout && spaces.sourceSpace(snapshot)) || existing;
    if (space) return receipt(space.id, snapshot);
    if (!access.mayControl()) return reject(403, "control_denied");
    let adopted = false;
    const result = await createTerminal(
      documents,
      {
        ...launcher,
        cwd: () => git.verify(source, path),
        async run(request) {
          const recovered = await recoverWorktreeTerminal(target, snapshot, id, verified);
          admit();
          if (recovered) {
            adopted = true;
            return recovered;
          }
          if (uncertain.has(id)) throw new WorktreeLaunchUncertain();
          try {
            return await launcher.run(request);
          } catch (error) {
            if (isWriteOutcomeUnknown(error)) uncertain.add(id);
            throw error;
          }
        },
        // An adopted shell can be retried if this layout placement fails.
        async kill(address) {
          if (!adopted) await launcher.kill(address);
        },
      },
      loginShell(),
      {
        coreId: core.coreId,
        version: snapshot.version,
        intent: {
          kind: "create-terminal",
          id,
          placement: { kind: "space" },
          run: { kind: "shell" },
          worktree: path,
        },
      },
    );
    if (result.kind === "conflict") continue;
    if (result.kind !== "settled" || result.obsolete) return reject(422, "invalid_worktree");
    layoutWatches?.notify(core.coreId, result.snapshot);
    if (worktreeAccessEnded(access, signal)) return reject(401, "session_required");
    return receipt(layoutIds({ id }).spaceId, result.snapshot);
  }
  return reject(503, "layout_unavailable");
}

async function worktrees(
  request: WorkbenchRequest,
  options: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  const entering = request.path === WORKTREE_ENTER_PATH;
  if (await access.authorize(entering ? "layout-edit" : "layout-read", body))
    return reject(403, "invalid_proof");
  const entry = entering ? worktreeEnterRequestSchema.safeParse(body) : undefined;
  const parsed = entry ?? worktreeCatalogRequestSchema.safeParse(body);
  if (!parsed.success) return reject(400, "invalid_request");

  const controller = new AbortController();
  const unwatch = access.watch(controller);
  const signal = request.signal
    ? AbortSignal.any([controller.signal, request.signal])
    : controller.signal;
  try {
    const core = await options.coreSessions.find(parsed.data.coreId, signal);
    if (!core) return reject(404, "core_unavailable");
    const repositories = options.repositories;
    const git = repositories?.projectorFor(core).worktreeTarget?.(signal);
    if (!repositories || !git) return reject(503, "worktree_catalog_unavailable");
    const target = { core, git, repositories, signal };
    if (entry?.success)
      return await enterInOrder(options.coreSessions, core.coreId, () =>
        enterWorktreeSpace(target, entry.data, options, access),
      );
    return await readWorktreeCatalog(
      target,
      worktreeCatalogRequestSchema.parse(parsed.data),
      access,
    );
  } catch (error) {
    if (worktreeAccessEnded(access, signal)) return reject(401, "session_required");
    if (isWriteOutcomeUnknown(error) || error instanceof WorktreeLaunchUncertain)
      return reject(504, "outcome_unknown");
    if (error instanceof WorktreeControlDenied) return reject(403, "control_denied");
    if (
      error instanceof CoreRpcError &&
      error.method === "terminal.run" &&
      error.kind === "spawn_failed"
    )
      return reject(503, "worktree_spawn_failed");
    return reject(503, entering ? "worktree_open_failed" : "worktree_catalog_unavailable");
  } finally {
    unwatch();
  }
}

/**
 * Terminals from a closed Pane or Tab: `keep` clears shared labels (terminals keep running without re-attaching
 * via `herdr.*`), while `end` terminates the processes. The layout write has already succeeded; report cleanup
 * failures per terminal rather than misreporting a layout rollback.
 */
async function releaseClosedTerminals(
  core: Pick<CoreSession, "kill" | "label">,
  terminals: readonly string[],
  disposition: "keep" | "end",
  readLatest: () => Promise<VersionedLayout>,
  committed: VersionedLayout,
): Promise<LayoutReleaseFailure[]> {
  // Re-read the shared document before cleanup to protect terminals just restored by another client. `end` may only be sent if the re-read succeeds.
  const latest = await readLatest().catch(() => undefined);
  const operation = disposition === "end" ? "end" : "label";
  const results = await Promise.all(
    terminals.map(async (address): Promise<LayoutReleaseFailure | undefined> => {
      if (!latest && operation === "end") return { address, operation, reason: "unconfirmed" };
      if (layoutShowsTerminal((latest ?? committed).value, address))
        return operation === "end" ? { address, operation, reason: "still_in_layout" } : undefined;

      try {
        const signal = AbortSignal.timeout(CLOSE_TIMEOUT_MS);
        if (operation === "end") await core.kill(address, signal);
        else
          await core.label(
            address,
            { [HERDR_SPACE_LABEL]: "", [HERDR_TAB_LABEL]: "", [TERMINAL_NAME_LABEL]: "" },
            signal,
          );
        return undefined;
      } catch {
        return { address, operation, reason: "unconfirmed" };
      }
    }),
  );
  return results.filter((failure) => failure !== undefined);
}

/**
 * Layout stream (NDJSON, SIGO-196): emits the current snapshot first, then re-reads and emits another whenever
 * core notifies of a document change. Writes from external clients (Herdr App, rodeo), this Environment, and
 * concurrent clients all converge on the same document version; ends on session expiry, window close, or caller
 * disconnect, and clients recover from a fresh snapshot on resubscribe. Slow consumers are throttled by stream
 * backpressure, and the hub retains only the latest snapshot without queuing history per client.
 */
async function watchLayoutStream(
  request: WorkbenchRequest,
  options: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  if (await access.authorize("layout-read", body)) return reject(403, "invalid_proof");
  const target = layoutWatchTargetSchema.safeParse(body);
  if (!target.success) return reject(400, "invalid_request");

  if (typeof body === "object" && body !== null && "subscription" in body) {
    const topic = topicRequestSchema.safeParse(body);
    const hub = options.layoutWatches;
    if (!topic.success) return reject(400, "invalid_request");
    if (!hub) return reject(503, "layout_unavailable");
    const { repositories, coreSessions } = options;
    return streamLayoutTopic({
      hub,
      findCore: (id, signal) => coreSessions.find(id, signal),
      requested: "coreIds" in target.data ? target.data.coreIds : [target.data.coreId],
      cursor: topic.data.cursor,
      signal: request.signal,
      access,
      ...(repositories?.subscribe && {
        subscribe: (notify) => repositories.subscribe?.(notify) ?? (() => {}),
      }),
      async project(core, layout, signal) {
        const projected = repositories
          ? await projectSpaceRepositories(repositories, core, layout.value, signal)
          : undefined;
        return {
          ...layout,
          home: homedir(),
          ...(projected && {
            repositories: projected.repositories,
            places: projected.places,
            pendingRepositories: projected.pending,
          }),
        };
      },
    });
  }

  const controller = new AbortController();
  const { signal } = controller;
  const abort = () => controller.abort();
  if (request.signal?.aborted) abort();
  else request.signal?.addEventListener("abort", abort, { once: true });
  const unwatch = access.watch(controller);
  let released = false;
  function release() {
    if (released) return;
    released = true;
    controller.abort();
    unwatch();
    request.signal?.removeEventListener("abort", abort);
  }

  if ("coreIds" in target.data) {
    return watchMultiCoreLayoutStream(
      Array.from(new Set(target.data.coreIds)),
      options,
      access,
      signal,
      release,
    );
  }

  const coreId = target.data.coreId;
  let subscription: LayoutSubscription | undefined;
  let first: VersionedLayout | undefined;
  try {
    const core = await options.coreSessions.find(coreId, signal);
    if (!core) {
      release();
      return reject(404, "core_unavailable");
    }
    if (!options.layoutWatches || !options.layoutWatches.canWatch(core, signal)) {
      release();
      return reject(501, "watch_unavailable");
    }
    subscription = await options.layoutWatches.subscribe(core, signal);
    first = (await subscription.snapshots.next()).value;
  } catch {
    subscription?.close();
    release();
    if (!access.active()) return reject(401, "session_required");
    return reject(503, "layout_unavailable");
  }
  if (!first || signal.aborted || !access.active()) {
    subscription.close();
    release();
    return reject(503, "layout_unavailable");
  }

  let open = true;
  let sink!: ReadableStreamDefaultController<Uint8Array>;
  function finish(failure?: Error) {
    if (!open) return;
    open = false;
    subscription?.close();
    release();
    if (failure) sink.error(failure);
    else sink.close();
  }
  /** Look up places from the terminal cwd table only without running Git; repository projections still refresh on full reads. */
  const event = (snapshot: VersionedLayout) =>
    layoutEvent(
      snapshot,
      options.repositories
        ? spacePlaces(snapshot.value, options.repositories.cwds(coreId))
        : undefined,
    );
  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller: ReadableStreamDefaultController<Uint8Array>) {
        sink = controller;
        controller.enqueue(event(first));
        signal.addEventListener("abort", () => finish(), { once: true });
      },
      async pull(controller) {
        try {
          // Each consumer reads only the latest snapshot; slow consumers are throttled by stream backpressure without queuing history in the hub.
          const next = await subscription.snapshots.next();
          if (!open) return;
          if (next.done || signal.aborted || !access.active()) return finish();
          controller.enqueue(event(next.value));
        } catch {
          finish();
        }
      },
      cancel() {
        if (!open) return;
        open = false;
        subscription?.close();
        release();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: STREAM_HIGH_WATER_BYTES }),
  );
  return new Response(stream, { status: 200, headers: STREAM_HEADERS });
}

/**
 * Multiplex multiple cores onto a single `/api/layout/watch` connection (protects the browser's 6-connection
 * HTTP/1.1 pool per origin): filters to currently available cores that support push, merges them into one
 * NDJSON stream, and tags each frame with `coreId`.
 */
async function watchMultiCoreLayoutStream(
  coreIds: readonly string[],
  options: WorkbenchOptions,
  access: WorkbenchAccess,
  signal: AbortSignal,
  release: () => void,
): Promise<Response> {
  const found: CoreSession[] = [];
  for (const coreId of coreIds) {
    try {
      const core = await options.coreSessions.find(coreId, signal);
      if (core) found.push(core);
    } catch {
      // Continue trying remaining cores if looking up one core fails.
    }
  }
  if (found.length === 0) {
    release();
    return reject(404, "core_unavailable");
  }
  const watchable = options.layoutWatches
    ? found.filter((core) => options.layoutWatches!.canWatch(core, signal))
    : [];
  if (watchable.length === 0) {
    release();
    return reject(501, "watch_unavailable");
  }

  const entries: { coreId: string; subscription: LayoutSubscription; first: VersionedLayout }[] =
    [];
  const closeAll = () => {
    for (const entry of entries) entry.subscription.close();
  };
  try {
    for (const core of watchable) {
      let subscription: LayoutSubscription | undefined;
      try {
        subscription = await options.layoutWatches!.subscribe(core, signal);
        const first = (await subscription.snapshots.next()).value;
        if (first) {
          entries.push({ coreId: core.coreId, subscription, first });
        } else {
          subscription.close();
        }
      } catch {
        subscription?.close();
      }
    }
  } catch {
    closeAll();
    release();
    if (!access.active()) return reject(401, "session_required");
    return reject(503, "layout_unavailable");
  }
  if (entries.length === 0 || signal.aborted || !access.active()) {
    closeAll();
    release();
    if (!access.active()) return reject(401, "session_required");
    return reject(503, "layout_unavailable");
  }

  const eventFor = (coreId: string, snapshot: VersionedLayout) =>
    layoutEvent(
      snapshot,
      options.repositories
        ? spacePlaces(snapshot.value, options.repositories.cwds(coreId))
        : undefined,
      coreId,
    );

  let open = true;
  let remaining = entries.length;
  let sink!: ReadableStreamDefaultController<Uint8Array>;
  function finish(failure?: Error) {
    if (!open) return;
    open = false;
    closeAll();
    release();
    if (failure) sink.error(failure);
    else sink.close();
  }

  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller: ReadableStreamDefaultController<Uint8Array>) {
        sink = controller;
        for (const entry of entries) {
          controller.enqueue(eventFor(entry.coreId, entry.first));
        }
        signal.addEventListener("abort", () => finish(), { once: true });
        for (const entry of entries) {
          void (async () => {
            try {
              while (!signal.aborted) {
                const next = await entry.subscription.snapshots.next();
                if (!open || signal.aborted) return;
                if (next.done || !access.active()) return;
                controller.enqueue(eventFor(entry.coreId, next.value));
              }
            } catch {
              // Exit this pump when a single core subscription ends; close the whole stream once all end so clients reconnect.
            } finally {
              entry.subscription.close();
              remaining -= 1;
              if (remaining <= 0) finish();
            }
          })();
        }
      },
      cancel() {
        if (!open) return;
        open = false;
        closeAll();
        release();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: STREAM_HIGH_WATER_BYTES }),
  );
  return new Response(stream, { status: 200, headers: STREAM_HEADERS });
}

/** Rerun an exited program: spawns a new terminal and updates layout Panes showing the old one; counts as a layout edit and requires `layout-edit` proof. */
async function rerun(
  request: WorkbenchRequest,
  options: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  if (await access.authorize("layout-edit", body)) return reject(403, "invalid_proof");
  const reference = terminalReferenceSchema.safeParse(
    typeof body === "object" && body && "reference" in body ? body.reference : undefined,
  );
  if (!reference.success) return reject(400, "invalid_request");
  // Rerunning starts a new process and requires control permission, same as creating a terminal (ADR-0008: permission equals takeover).
  if (!access.mayControl()) return reject(403, "control_denied");
  try {
    const address = await options.reruns.rerun(reference.data);
    if (!access.active()) return reject(401, "session_required");
    return send(200, { address } satisfies TerminalRerunReceipt);
  } catch (error) {
    if (isWriteOutcomeUnknown(error)) {
      return send(504, { error: "outcome_unknown", outcomeUnknown: true });
    }
    if (!access.active()) return reject(401, "session_required");
    if (error instanceof TerminalUnavailable) return reject(404, "terminal_unavailable");
    return reject(503, "core_unavailable");
  }
}

const fallbackScratches = new WeakMap<CoreSessions, ScratchTerminals>();

function scratchCoordinator(options: WorkbenchOptions): ScratchTerminals {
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
function summonScratch(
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
function removeScratch(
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

/** Close an Inbox stream if its backlog exceeds this byte limit; clients restart from a fresh snapshot on reconnect. */
const MAX_INBOX_BACKLOG_BYTES = 1024 * 1024;
const inboxReplays = new WeakMap<object, InboxReplay>();

/**
 * Inbox stream (NDJSON): emits the current snapshot first, then deltas as the projection changes. Ends when
 * all cores disconnect, core changes, session expires, window closes, or consumer backlogs; clients recover
 * from a fresh snapshot on resubscribe. Reused by the Desktop Local workbench when connecting directly to local core.
 */
export function streamInbox(
  agents: {
    current(): Pick<NonNullable<ReturnType<InboxSource["current"]>>, "inbox"> | undefined;
    subscribe: InboxSource["subscribe"];
  },
  access: Pick<WorkbenchAccess, "active" | "watch">,
  closed?: AbortSignal,
  resume?: { cursor?: InboxCursor | undefined },
): Response {
  const first = agents.current();
  if (!first) return reject(503, "core_unavailable");
  const replay = resume ? (inboxReplays.get(agents) ?? new InboxReplay()) : undefined;
  if (replay) inboxReplays.set(agents, replay);
  const checkpoint = replay?.find(resume?.cursor);
  const controller = new AbortController();
  const { signal } = controller;
  let open = true;
  let release: (() => void) | undefined;
  // Caller aborted the read (renderer abandoned fetch or client disconnected): end the stream and release subscriptions even if `cancel` never fired.
  const abort = () => controller.abort();
  const stream = new ReadableStream<Uint8Array>(
    {
      start(sink) {
        let previous = first.inbox;
        // On backlog overflow, `abort` synchronously closes the stream; drop subsequent writes instead of enqueueing into a closed stream.
        function write(event: object) {
          if (signal.aborted) return;
          sink.enqueue(ndjson(event));
          if (backlog(sink) > MAX_INBOX_BACKLOG_BYTES) controller.abort();
        }
        function writeChange(
          before: typeof previous | undefined,
          next: typeof previous,
          reconnect = false,
        ) {
          const cursor = replay?.checkpoint(next);
          if (!before) {
            write({ kind: "snapshot", inbox: next, ...(cursor && { cursor }) });
            return;
          }
          const changes = diffInbox(before, next);
          if (reconnect && cursor && !changes.length) write({ kind: "resumed", cursor });
          for (const [index, change] of changes.entries())
            write(index === changes.length - 1 && cursor ? { ...change, cursor } : change);
        }
        writeChange(checkpoint, previous, true);
        const unsubscribe = agents.subscribe(() => {
          if (signal.aborted) return;
          if (!access.active()) return controller.abort();
          const projected = agents.current();
          if (!projected) return controller.abort();
          writeChange(previous, projected.inbox);
          previous = projected.inbox;
        });
        const unwatch = access.watch(controller);
        closed?.addEventListener("abort", abort, { once: true });
        if (closed?.aborted) abort();
        release = () => {
          unsubscribe();
          unwatch();
          closed?.removeEventListener("abort", abort);
        };
        function finish() {
          if (!open) return;
          open = false;
          release?.();
          // Disconnect with an error if backlog remains above the high-water mark (equivalent to Node response needing drain); otherwise close normally.
          if (backlog(sink) >= STREAM_HIGH_WATER_BYTES)
            sink.error(new Error("inbox stream backlog"));
          else sink.close();
        }
        if (signal.aborted) finish();
        else signal.addEventListener("abort", finish, { once: true });
      },
      cancel() {
        if (!open) return;
        open = false;
        release?.();
        controller.abort();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: STREAM_HIGH_WATER_BYTES }),
  );
  return new Response(stream, { status: 200, headers: STREAM_HEADERS });
}
