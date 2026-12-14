import type { RepositoryProjection } from "@sigo/environment/contract";
import type {
  CoreMachineTarget,
  CoreSessions,
  WorktreeCatalogTarget,
} from "@sigo/environment/server";
import type { WorktreeRejection } from "@sigo/layout/server";
import type { HostRuntime, HostRuntimeId } from "@sigo/model-access/server";
import type { ControlHolder } from "@sigo/terminals/contract";
import type { ScratchTerminals, TerminalControl } from "@sigo/terminals/server";

import type { MaybeAsync } from "./access-authority.ts";
import type { AgentLimitsReader } from "./agent-limits.ts";
import type { LayoutWatchHub } from "./layout-watch.ts";
import type { TerminalReruns } from "./terminal-rerun.ts";

/** Workbench request, options, and caller-access contracts shared by every route module. */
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
  cwds: (coreId: string) => ReadonlyMap<string, string>;
  subscribe?(listener: () => void): () => void;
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

export interface WorkbenchAccess {
  controlScopeId: string;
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
