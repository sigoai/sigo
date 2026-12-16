import {
  AgentLimitState,
  AgentLimitWindowKind,
  AgentPresetAvailability,
  isDaemonRpcError,
  StatusCode,
  WorktreeBranchPlanKind,
  WorktreeCatalogKind,
  WorktreeIntentKind,
  type ProtoAgentLimitEntry,
  type ProtoGetAgentAvailabilityResponse,
  type ProtoGetWorktreeCatalogResponse,
  type ProtoWorktreeIntent,
} from "@sigo/daemon-protocol";
import {
  WORKTREE_CATALOG_PATH,
  WORKTREE_ENTER_PATH,
  type WorktreeCatalog,
  type WorktreeIntent,
} from "@sigo/environment/contract";
import {
  AGENT_AVAILABILITY_PATH,
  versionedLayoutSchema,
  type AgentAvailability,
  type VersionedLayout,
} from "@sigo/layout/contract";
import {
  AGENT_LIMITS_PATH,
  type AgentLimitAgent,
  type AgentLimitReading,
  type AgentLimitWindow,
} from "@sigo/model-access/contract";

export interface ProtoWorktreeHttpReply {
  readonly status: number;
  readonly body: unknown;
}

const DOMAIN_CODE_HTTP_STATUS: Readonly<Record<string, number>> = {
  invalid_request: 400,
  session_required: 401,
  invalid_proof: 403,
  control_denied: 403,
  outside_root: 403,
  core_unavailable: 404,
  terminal_unavailable: 404,
  worktree_source_changed: 422,
  invalid_worktree: 422,
  invalid_branch: 422,
  worktree_exists: 422,
  worktree_state_changed: 422,
  worktree_failed: 422,
  worktree_catalog_unavailable: 503,
  worktree_spawn_failed: 503,
  worktree_open_failed: 503,
  layout_unavailable: 503,
  agent_availability_unknown: 503,
  agent_limits_unknown: 503,
  outcome_unknown: 504,
};

function defaultErrorForPath(path: string): string {
  switch (path) {
    case WORKTREE_CATALOG_PATH:
      return "worktree_catalog_unavailable";
    case WORKTREE_ENTER_PATH:
      return "worktree_open_failed";
    case AGENT_AVAILABILITY_PATH:
      return "agent_availability_unknown";
    case AGENT_LIMITS_PATH:
      return "agent_limits_unknown";
    default:
      return "core_unavailable";
  }
}

interface DaemonRpcErrorLike {
  readonly status: StatusCode;
  readonly domainCode: string;
}

function asDaemonRpcError(error: unknown): DaemonRpcErrorLike | undefined {
  if (isDaemonRpcError(error)) return error;
  if (
    error instanceof Error &&
    "status" in error &&
    typeof error.status === "number" &&
    "domainCode" in error &&
    typeof error.domainCode === "string"
  ) {
    return { status: error.status as StatusCode, domainCode: error.domainCode };
  }
  return undefined;
}

export function mapWorktreeRpcError(path: string, error: unknown): ProtoWorktreeHttpReply {
  const rpcError = asDaemonRpcError(error);
  if (rpcError) {
    const code = rpcError.domainCode || defaultErrorForPath(path);
    if (code === "outcome_unknown" || rpcError.status === StatusCode.DEADLINE_EXCEEDED) {
      return { status: 504, body: { error: "outcome_unknown", outcomeUnknown: true } };
    }
    const mapped = DOMAIN_CODE_HTTP_STATUS[code];
    if (mapped !== undefined) {
      return { status: mapped, body: { error: code } };
    }
    if (rpcError.status === StatusCode.INVALID_ARGUMENT) {
      return { status: 400, body: { error: code } };
    }
    if (rpcError.status === StatusCode.UNAUTHENTICATED) {
      return { status: 401, body: { error: "session_required" } };
    }
    if (rpcError.status === StatusCode.PERMISSION_DENIED) {
      return { status: 403, body: { error: code } };
    }
    if (rpcError.status === StatusCode.NOT_FOUND) {
      return { status: 404, body: { error: code } };
    }
    if (rpcError.status === StatusCode.FAILED_PRECONDITION) {
      return { status: 422, body: { error: code } };
    }
    return { status: 503, body: { error: code } };
  }
  return { status: 503, body: { error: defaultErrorForPath(path) } };
}

function decodeWorktreeIntent(intent: ProtoWorktreeIntent | undefined): WorktreeIntent | undefined {
  if (!intent) return undefined;
  switch (intent.kind) {
    case WorktreeIntentKind.INVALID:
      return { kind: "invalid" };
    case WorktreeIntentKind.CONFLICT:
      return intent.path ? { kind: "conflict", path: intent.path } : { kind: "invalid" };
    case WorktreeIntentKind.OPEN:
      return intent.path ? { kind: "open", path: intent.path } : { kind: "invalid" };
    case WorktreeIntentKind.EXISTING_BRANCH:
      return intent.path ? { kind: "existing-branch", path: intent.path } : { kind: "invalid" };
    case WorktreeIntentKind.NEW_BRANCH:
      return intent.path ? { kind: "new-branch", path: intent.path } : { kind: "invalid" };
    default:
      return undefined;
  }
}

export function decodeWorktreeCatalog(reply: ProtoGetWorktreeCatalogResponse): WorktreeCatalog {
  if (reply.kind === WorktreeCatalogKind.NOT_GIT || !reply.source) {
    return { kind: "not-git" };
  }
  const intent = decodeWorktreeIntent(reply.intent);
  return {
    kind: "repository",
    source: {
      commonDir: reply.source.commonDir,
      checkout: reply.source.checkout,
    },
    main: reply.main,
    checkouts: reply.checkouts.map((entry) => ({
      path: entry.path,
      branch: entry.branch ?? null,
      head: entry.head ?? null,
      ...(entry.space && { space: { id: entry.space.id, name: entry.space.name } }),
    })),
    ...(intent && { intent }),
  };
}

export function encodeBranchPlanKind(
  kind: "open" | "existing-branch" | "new-branch",
): WorktreeBranchPlanKind {
  switch (kind) {
    case "open":
      return WorktreeBranchPlanKind.OPEN;
    case "existing-branch":
      return WorktreeBranchPlanKind.EXISTING_BRANCH;
    case "new-branch":
      return WorktreeBranchPlanKind.NEW_BRANCH;
  }
}

function decodePresetAvailability(value: AgentPresetAvailability): "available" | "missing" {
  return value === AgentPresetAvailability.AVAILABLE ? "available" : "missing";
}

export function decodeAgentAvailability(
  reply: ProtoGetAgentAvailabilityResponse,
): AgentAvailability {
  return {
    claude: decodePresetAvailability(reply.claude),
    codex: decodePresetAvailability(reply.codex),
    opencode: decodePresetAvailability(reply.opencode),
    antigravity: decodePresetAvailability(reply.antigravity),
  };
}

function decodeLimitWindowKind(kind: AgentLimitWindowKind): AgentLimitWindow["kind"] {
  switch (kind) {
    case AgentLimitWindowKind.SESSION:
      return "session";
    case AgentLimitWindowKind.WEEKLY:
      return "weekly";
    default:
      return "other";
  }
}

export function decodeAgentLimitEntry(entry: ProtoAgentLimitEntry): AgentLimitReading {
  if (entry.state === AgentLimitState.UNREPORTED) {
    return { state: "unreported", reportedAt: entry.reportedAtMs };
  }
  if (entry.state === AgentLimitState.REPORTED) {
    return {
      state: "reported",
      reportedAt: entry.reportedAtMs,
      windows: entry.windows.map((w) => ({
        kind: decodeLimitWindowKind(w.kind),
        label: w.label ?? null,
        usedPercent: w.usedPercent,
        resetsAt: w.hasResetsAt ? w.resetsAtMs : null,
      })),
    };
  }
  return { state: "none" };
}

export function isAgentLimitAgent(value: string): value is AgentLimitAgent {
  return value === "claude-code" || value === "codex" || value === "antigravity";
}

export function decodeVersionedSnapshot(version: number, raw: string | undefined): VersionedLayout {
  let value: unknown = null;
  if (raw) {
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
  }
  return versionedLayoutSchema.parse({ version, value });
}
