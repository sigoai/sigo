import { environmentTakenReasonSchema } from "@sigo/relay/contract";
import { z } from "zod";

// Cross-process Environment shapes: Host daemon single-instance lock holder, Desktop's hosting state for Host daemon, and core source/candidates.
// Host daemon, Desktop main process, and Web renderer derive types from here, while each side still safeParses as external input.

/** The application hosting the daemon. The value is recorded for display. */
export const hostDaemonLauncherSchema: z.ZodEnum<{ desktop: "desktop"; cli: "cli" }> = z.enum([
  "desktop",
  "cli",
]);
export type HostDaemonLauncher = z.infer<typeof hostDaemonLauncherSchema>;

/** Running Host daemon instance (holder of the single-instance lock): host, PID, and start time in ms. */
export const hostDaemonHolderSchema: z.ZodObject<{
  host: typeof hostDaemonLauncherSchema;
  pid: z.ZodNumber;
  startedAt: z.ZodNumber;
}> = z.object({
  host: hostDaemonLauncherSchema,
  pid: z.number().int().positive(),
  startedAt: z.number().int().nonnegative(),
});
export type HostDaemonHolder = z.infer<typeof hostDaemonHolderSchema>;

/**
 * Desktop's hosting state for Host daemon. `restarting` covers starting up and waiting for backoff restart after an unexpected exit;
 * `external` means another Host daemon (typically CLI sigo) already serves the state directory: Desktop connects as a client via
 * local credentials without managing its lifecycle, and takes over hosting after it exits.
 */
export const hostDaemonStateSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      state: z.ZodEnum<{ running: "running"; restarting: "restarting"; stopped: "stopped" }>;
    }>,
    z.ZodObject<{ state: z.ZodLiteral<"external">; holder: typeof hostDaemonHolderSchema }>,
  ],
  "state"
> = z.discriminatedUnion("state", [
  z.object({ state: z.enum(["running", "restarting", "stopped"]) }),
  z.object({ state: z.literal("external"), holder: hostDaemonHolderSchema }),
]);
export type HostDaemonState = z.infer<typeof hostDaemonStateSchema>;

/**
 * Display copy for a Host daemon holder: `headline` is a single-line status (tray, settings heading),
 * and `detail` includes the PID and start time (`sigo status`, startup refusal, settings details).
 */
export function describeHostDaemonHolder({ host, pid, startedAt }: HostDaemonHolder): {
  headline: string;
  detail: string;
} {
  const headlinePlace = host === "desktop" ? "desktop app" : "CLI";
  const detailPlace = host === "desktop" ? "Desktop app" : "CLI";
  const since = new Date(startedAt).toLocaleString("en-US", { hour12: false });
  return {
    headline: `Computer service running via ${headlinePlace}`,
    detail: `${detailPlace} (PID ${pid}, since ${since})`,
  };
}

/** Maximum length of a core socket path; absolute-path checks live in `/server` (dependent on Node path rules). */
export const MAX_CORE_SOCKET_PATH = 4096;

const coreSocketSchema = z.string().min(1).max(MAX_CORE_SOCKET_PATH);

/** Where core sockets come from: explicit is HC_SOCKET (or caller-pinned list), selected is a saved choice, scanned is local scan. */
export const coreSourceSchema: z.ZodObject<{
  kind: z.ZodEnum<{ explicit: "explicit"; selected: "selected"; scanned: "scanned" }>;
  sockets: z.ZodArray<z.ZodString>;
}> = z.object({
  kind: z.enum(["explicit", "selected", "scanned"]),
  sockets: z.array(coreSocketSchema),
});
export type CoreSource = z.infer<typeof coreSourceSchema>;

/** Single reachability check: includes coreIds for each core when reachable. */
export const coreReportSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      source: typeof coreSourceSchema;
      state: z.ZodLiteral<"reachable">;
      coreIds: z.ZodArray<z.ZodString>;
    }>,
    z.ZodObject<{ source: typeof coreSourceSchema; state: z.ZodLiteral<"unreachable"> }>,
  ],
  "state"
> = z.discriminatedUnion("state", [
  z.object({
    source: coreSourceSchema,
    state: z.literal("reachable"),
    coreIds: z.array(z.string()),
  }),
  z.object({ source: coreSourceSchema, state: z.literal("unreachable") }),
]);
export type CoreReport = z.infer<typeof coreReportSchema>;

/**
 * A configured `hc machine` target (SIGO-200): the local core connects over SSH to a core on another machine.
 * `id` is the remote core's permanent identity, paired with `name` (local core's alias and address prefix) for routing and deduplication.
 * `state` mirrors core's `connecting` / `connected` / `needs_login` / `unreachable`; `since_ms` is the disconnect timestamp when offline.
 */
export const coreMachineSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  state: z.ZodString;
  since_ms: z.ZodDefault<z.ZodNullable<z.ZodNumber>>;
  why: z.ZodDefault<z.ZodNullable<z.ZodString>>;
  host: z.ZodDefault<z.ZodNullable<z.ZodString>>;
  version: z.ZodDefault<z.ZodNullable<z.ZodString>>;
}> = z.object({
  id: z.string().min(1).max(256),
  name: z.string().min(1).max(256),
  state: z.string().min(1).max(32),
  since_ms: z.number().int().nonnegative().nullable().default(null),
  why: z.string().max(4096).nullable().default(null),
  host: z.string().max(256).nullable().default(null),
  version: z.string().max(64).nullable().default(null),
});
export type CoreMachine = z.infer<typeof coreMachineSchema>;

/** Whether the target is online: only `connected` supports reading/writing layout, starting terminals, and reading the directory. */
export function machineConnected(machine: Pick<CoreMachine, "state">): boolean {
  return machine.state === "connected";
}

/** Locally scanned core candidate: includes coreId and terminal count when reachable. */
export const coreCandidateSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      socket: z.ZodString;
      state: z.ZodLiteral<"reachable">;
      coreId: z.ZodString;
      terminals: z.ZodNumber;
    }>,
    z.ZodObject<{ socket: z.ZodString; state: z.ZodLiteral<"unreachable"> }>,
  ],
  "state"
> = z.discriminatedUnion("state", [
  z.object({
    socket: coreSocketSchema,
    state: z.literal("reachable"),
    coreId: z.string(),
    terminals: z.number().int().nonnegative(),
  }),
  z.object({ socket: coreSocketSchema, state: z.literal("unreachable") }),
]);
export type CoreCandidate = z.infer<typeof coreCandidateSchema>;

/**
 * Display name for a core derived from its socket filename: `default.sock` displays as "Default core".
 * Used to disambiguate same-named Spaces and candidates when a Computer has multiple cores; UI never exposes coreId.
 */
export function coreDisplayName(socket: string): string {
  const filename = socket.startsWith("\\\\.\\pipe\\")
    ? socket.slice("\\\\.\\pipe\\".length).replace(/^herdr-core-[a-z0-9]*-/i, "")
    : socket.split("/").at(-1);
  const name = filename?.replace(/\.sock$/, "") || socket;
  return name === "default" ? "Default core" : name;
}

const repositoryPath = z.string().min(1).max(MAX_CORE_SOCKET_PATH);
const repositoryBranch = z.string().min(1).max(256).nullable();

type RepositoryWorktreeSchema = z.ZodObject<{
  path: z.ZodString;
  branch: z.ZodNullable<z.ZodString>;
  head: z.ZodDefault<z.ZodNullable<z.ZodString>>;
}>;
type RepositoryCheckoutSchema = z.ZodObject<{
  path: z.ZodString;
  branch: z.ZodNullable<z.ZodString>;
  head: z.ZodDefault<z.ZodNullable<z.ZodString>>;
  behind: z.ZodNullable<z.ZodNumber>;
  linked: z.ZodBoolean;
}>;
type RepositoryProjectionSchema = z.ZodObject<{
  commonDir: z.ZodString;
  branch: z.ZodNullable<z.ZodString>;
  head: z.ZodNullable<z.ZodString>;
  behind: z.ZodNullable<z.ZodNumber>;
  worktrees: z.ZodArray<RepositoryWorktreeSchema>;
  checkout: RepositoryCheckoutSchema;
}>;

/**
 * A repository worktree: checkout directory, current branch (null on detached HEAD or bare repo), and 7-char short HEAD commit.
 * UI displays `head` instead of branch name when HEAD is detached.
 */
export const repositoryWorktreeSchema: RepositoryWorktreeSchema = z.object({
  path: repositoryPath,
  branch: repositoryBranch,
  head: repositoryBranch.default(null),
});
export type RepositoryWorktree = z.infer<typeof repositoryWorktreeSchema>;

/**
 * Checkout where a Space lives (SIGO-198): which worktree contains the first terminal's cwd (or the Space folder if unavailable).
 * `path` is that worktree's root; `linked` is true for a linked worktree when the repo has a main checkout; `branch`/`head`/`behind`
 * belong to this checkout, not the main worktree. Repository identity is keyed by `commonDir` (Git common dir) and owning target.
 */
export const repositoryCheckoutSchema: RepositoryCheckoutSchema = z.object({
  path: repositoryPath,
  branch: repositoryBranch,
  head: repositoryBranch.default(null),
  behind: z.number().int().nonnegative().nullable(),
  linked: z.boolean(),
});
export type RepositoryCheckout = z.infer<typeof repositoryCheckoutSchema>;

/**
 * Repository projection for a Space (ADR-0009): computed by Environment via read-only git and delivered with layout projection.
 * `commonDir` is the repository identity (Git common dir); `branch`, `head`, `behind` describe the main worktree;
 * `checkout` holds the branch, short commit, and behind count of the Space's actual checkout (SIGO-198);
 * `worktrees` lists all worktrees from `git worktree list`, with the main worktree first.
 */
export const repositoryProjectionSchema: RepositoryProjectionSchema = z.object({
  commonDir: repositoryPath,
  branch: repositoryBranch,
  head: z.string().min(1).max(64).nullable(),
  behind: z.number().int().nonnegative().nullable(),
  worktrees: z.array(repositoryWorktreeSchema),
  checkout: repositoryCheckoutSchema,
});
export type RepositoryProjection = z.infer<typeof repositoryProjectionSchema>;

export const WORKTREE_CATALOG_PATH = "/api/worktrees/catalog";
export const WORKTREE_ENTER_PATH = "/api/worktrees/enter";

const checkoutScopeSchema: z.ZodObject<{
  commonDir: z.ZodString;
  checkout: z.ZodString;
}> = z.object({ commonDir: repositoryPath, checkout: repositoryPath });
export type WorktreeSource = z.infer<typeof checkoutScopeSchema>;
const worktreeSpaceSchema = z.object({
  coreId: z.string().min(1).max(256),
  spaceId: z.string().min(1).max(256),
});
const worktreeBranchSchema = z.string().min(1).max(255);
const worktreeBranchPlanSchema: z.ZodObject<{
  kind: z.ZodEnum<{
    open: "open";
    "existing-branch": "existing-branch";
    "new-branch": "new-branch";
  }>;
  path: z.ZodString;
}> = z.object({
  kind: z.enum(["open", "existing-branch", "new-branch"]),
  path: repositoryPath,
});
export type WorktreeBranchPlan = z.infer<typeof worktreeBranchPlanSchema>;

const worktreeChoiceSchema: z.ZodType<
  { kind: "open"; path: string } | { kind: "branch"; branch: string; expected: WorktreeBranchPlan }
> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("open"), path: repositoryPath }),
  z.object({
    kind: z.literal("branch"),
    branch: worktreeBranchSchema,
    expected: worktreeBranchPlanSchema,
  }),
]);
export type WorktreeChoice = z.infer<typeof worktreeChoiceSchema>;

export const worktreeCatalogRequestSchema: z.ZodType<{
  coreId: string;
  spaceId: string;
  source?: WorktreeSource | undefined;
  branch?: string | undefined;
}> = worktreeSpaceSchema.extend({
  source: checkoutScopeSchema.optional(),
  branch: worktreeBranchSchema.optional(),
});

export const worktreeEnterRequestSchema: z.ZodType<{
  coreId: string;
  spaceId: string;
  source: WorktreeSource;
  choice: WorktreeChoice;
}> = worktreeSpaceSchema.extend({
  source: checkoutScopeSchema,
  choice: worktreeChoiceSchema,
});

const worktreeIntentSchema: z.ZodType<
  { kind: "invalid" } | { kind: "conflict"; path: string } | WorktreeBranchPlan
> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("invalid") }),
  z.object({ kind: z.literal("conflict"), path: repositoryPath }),
  z.object({ kind: z.literal("open"), path: repositoryPath }),
  z.object({ kind: z.literal("existing-branch"), path: repositoryPath }),
  z.object({ kind: z.literal("new-branch"), path: repositoryPath }),
]);
export type WorktreeIntent = z.infer<typeof worktreeIntentSchema>;

const catalogCheckoutSchema: z.ZodType<
  RepositoryWorktree & { space?: { id: string; name: string } | undefined }
> = repositoryWorktreeSchema.extend({
  space: z.object({ id: z.string(), name: z.string() }).optional(),
});
export type WorktreeCatalog =
  | { kind: "not-git" }
  | {
      kind: "repository";
      source: WorktreeSource;
      main: string;
      checkouts: z.infer<typeof catalogCheckoutSchema>[];
      intent?: WorktreeIntent | undefined;
    };

export const worktreeCatalogSchema: z.ZodType<WorktreeCatalog> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("not-git") }),
  z.object({
    kind: z.literal("repository"),
    source: checkoutScopeSchema,
    main: repositoryPath,
    checkouts: z.array(catalogCheckoutSchema),
    intent: worktreeIntentSchema.optional(),
  }),
]);

/**
 * Local owner links this Computer to an Account (same implementation as `sigo login`: obtains an Account session, registers an
 * EnvironmentLink with the Environment identity, then reconnects Relay). `POST /api/account/link {service}` starts a device-code
 * flow (local page; replaces any in-progress round); passing `bearer` registers directly using the caller's existing Account session
 * (Desktop main process: PKCE login session) and completes in the response. `POST /api/account/link/status` reads current status.
 * Open to Local owner only.
 */
export const ACCOUNT_LINK_PATH = "/api/account/link";
export const ACCOUNT_LINK_STATUS_PATH = "/api/account/link/status";

export const accountLinkRequestSchema: z.ZodObject<{
  service: z.ZodString;
  bearer: z.ZodOptional<z.ZodString>;
}> = z.object({
  service: z.string().max(2048),
  /** Caller's existing Account session token: Host daemon uses it once for registration without persisting or signing it out (session remains caller-owned). */
  bearer: z.string().min(1).max(4096).optional(),
});

/** Progress of an Account link round: awaiting confirmation, linked, or finished with a reason. */
export const accountLinkLoginStateSchema: z.ZodEnum<{
  pending: "pending";
  linked: "linked";
  denied: "denied";
  expired: "expired";
  quota_reached: "quota_reached";
  environment_taken: "environment_taken";
  failed: "failed";
}> = z.enum([
  "pending",
  "linked",
  "denied",
  "expired",
  "quota_reached",
  "environment_taken",
  "failed",
]);
export type AccountLinkLoginState = z.infer<typeof accountLinkLoginStateSchema>;

export const accountLinkStatusSchema: z.ZodObject<{
  linked: z.ZodNullable<
    z.ZodObject<{
      service: z.ZodString;
      accountId: z.ZodString;
      accountName: z.ZodOptional<z.ZodString>;
    }>
  >;
  login: z.ZodNullable<
    z.ZodObject<{
      state: typeof accountLinkLoginStateSchema;
      service: z.ZodString;
      userCode: z.ZodNullable<z.ZodString>;
      verificationUri: z.ZodNullable<z.ZodString>;
      expiresAt: z.ZodNullable<z.ZodNumber>;
      quota: z.ZodOptional<z.ZodNumber>;
      reason: z.ZodOptional<typeof environmentTakenReasonSchema>;
    }>
  >;
}> = z.object({
  /** Service and Account currently linked to this Computer; null if not linked or unlinked. */
  linked: z
    .object({
      service: z.string(),
      accountId: z.string(),
      accountName: z.string().optional(),
    })
    .nullable(),
  /** Most recent page-initiated link round in this run; null if none. Fields like userCode are only populated while `pending`. */
  login: z
    .object({
      state: accountLinkLoginStateSchema,
      service: z.string(),
      userCode: z.string().nullable(),
      verificationUri: z.string().nullable(),
      expiresAt: z.number().int().nullable(),
      /** Computer quota on the Account when `quota_reached`. */
      quota: z.number().int().nonnegative().optional(),
      /** Why the Computer could not link when `environment_taken`; absent when the Service did not say. */
      reason: environmentTakenReasonSchema.optional(),
    })
    .nullable(),
});
export type AccountLinkStatus = z.infer<typeof accountLinkStatusSchema>;

/** Longest Computer name the Environment identity keeps; longer hostnames are truncated. */
export const COMPUTER_NAME_MAX_LENGTH = 64;

/** Normalizes a raw hostname into the Computer name shown in "My computers" (truncated, never empty). */
export function normalizeComputerName(rawHostname: string): string {
  return rawHostname.slice(0, COMPUTER_NAME_MAX_LENGTH) || "Sigo";
}

/**
 * Computer name override (`SIGO_COMPUTER_NAME`, set by `pnpm dev:desktop --agent` per worktree): trimmed, single line without
 * control characters, capped at COMPUTER_NAME_MAX_LENGTH. Anything else is ignored in favour of the hostname.
 */
export const computerNameOverrideSchema: z.ZodPipe<z.ZodString, z.ZodTransform<string, string>> = z
  .string()
  .trim()
  .min(1)
  // oxlint-disable-next-line no-control-regex -- rejecting control characters is the point of this check
  .regex(/^[^\u0000-\u001f\u007f]+$/)
  .transform((name) => name.slice(0, COMPUTER_NAME_MAX_LENGTH));

/**
 * `POST /api/environment`: this Computer's Environment id and name (hostname shown in "My computers"). Local owner only:
 * Desktop main process uses this to tag the workbench page with the local Environment and highlight itself in "My computers",
 * rather than reading the Environment state directory directly (ADR-0014).
 */
export const LOCAL_ENVIRONMENT_PATH = "/api/environment";

export const localEnvironmentSchema: z.ZodObject<{ id: z.ZodString; name: z.ZodString }> = z.object(
  {
    id: z.string().min(1).max(128),
    name: z.string().max(256),
  },
);
export type LocalEnvironment = z.infer<typeof localEnvironmentSchema>;

/**
 * Local Environment runtime status endpoints (SIGO-165, ADR-0014): core selection, connection log, and Host daemon status.
 * All are `POST` and open to Local owner only (Desktop window, local browser); Trusted devices calling through Relay get 403 `owner_only`.
 */
export const CORE_STATE_PATH = "/api/core";
export const CORE_SELECT_PATH = "/api/core/select";
export const CORE_LOG_PATH = "/api/core/log";
export const CORE_POWER_PATH = "/api/core/power";
// Existing Desktop and Web clients use this route to discover the current local holder.
export const HOST_DAEMON_STATUS_PATH = "/api/companion";

/** System sleep/resume event reported by Desktop main process to Host daemon (SIGO-257). */
export const corePowerEventKindSchema: z.ZodEnum<{ suspend: "suspend"; resume: "resume" }> = z.enum(
  ["suspend", "resume"],
);
export type CorePowerEventKind = z.infer<typeof corePowerEventKindSchema>;

export const corePowerEventSchema: z.ZodObject<{
  event: typeof corePowerEventKindSchema;
  at: z.ZodNumber;
}> = z.object({
  event: corePowerEventKindSchema,
  at: z.number().int().nonnegative(),
});
export type CorePowerEvent = z.infer<typeof corePowerEventSchema>;

export const corePowerReplySchema: z.ZodObject<{
  ok: z.ZodLiteral<true>;
  state: z.ZodEnum<{ suspended: "suspended"; probing: "probing"; idle: "idle" }>;
}> = z.object({
  ok: z.literal(true),
  state: z.enum(["suspended", "probing", "idle"]),
});
export type CorePowerReply = z.infer<typeof corePowerReplySchema>;

/** `POST /api/core`: whether the current source is reachable and locally scanned candidates. */
export const coreStateSchema: z.ZodObject<{
  current: typeof coreReportSchema;
  candidates: z.ZodArray<typeof coreCandidateSchema>;
}> = z.object({
  current: coreReportSchema,
  candidates: z.array(coreCandidateSchema),
});
export type CoreState = z.infer<typeof coreStateSchema>;

/** `POST /api/core/select {socket}`: socket must be one of the local candidates. */
export const coreSelectRequestSchema: z.ZodObject<{ socket: z.ZodString }> = z.object({
  socket: coreSocketSchema,
});

/**
 * Selection result: `selected` saved and switched (streams to the old core close), `explicit` means core is pinned by HC_SOCKET
 * or startup flags and cannot be changed, `not_found` means the socket is no longer among local candidates.
 */
export const coreSelectOutcomeSchema: z.ZodEnum<{
  selected: "selected";
  explicit: "explicit";
  not_found: "not_found";
}> = z.enum(["selected", "explicit", "not_found"]);
export type CoreSelectOutcome = z.infer<typeof coreSelectOutcomeSchema>;

export const coreSelectReplySchema: z.ZodObject<{ outcome: typeof coreSelectOutcomeSchema }> =
  z.object({ outcome: coreSelectOutcomeSchema });

/** Fault scope in connection logs. Existing readers use `companion` for the Host daemon. */
export const coreLogScopeSchema: z.ZodEnum<{
  local_core: "local_core";
  companion: "companion";
  terminal_host: "terminal_host";
  machine_target: "machine_target";
  pane: "pane";
}> = z.enum(["local_core", "companion", "terminal_host", "machine_target", "pane"]);
export type CoreLogScope = z.infer<typeof coreLogScopeSchema>;

/** Stage in the connection log: connect, handshake, single RPC, heartbeat probe, close, identity check, and core selection. */
export const coreLogStageSchema: z.ZodEnum<{
  connect: "connect";
  handshake: "handshake";
  rpc: "rpc";
  heartbeat: "heartbeat";
  close: "close";
  identity: "identity";
  select: "select";
}> = z.enum(["connect", "handshake", "rpc", "heartbeat", "close", "identity", "select"]);
export type CoreLogStage = z.infer<typeof coreLogStageSchema>;

/** Connection log entry kind. */
export const coreLogKindSchema: z.ZodEnum<{
  connected: "connected";
  unreachable: "unreachable";
  selected: "selected";
  reconnecting: "reconnecting";
  degraded: "degraded";
}> = z.enum(["connected", "unreachable", "selected", "reconnecting", "degraded"]);
export type CoreLogKind = z.infer<typeof coreLogKindSchema>;

/** Recovery or diagnostic outcome in the connection log. */
export const coreLogOutcomeSchema: z.ZodEnum<{
  ok: "ok";
  recovered: "recovered";
  failed: "failed";
  reconnecting: "reconnecting";
  stale: "stale";
  suspended: "suspended";
  probing: "probing";
  identity_changed: "identity_changed";
  selected: "selected";
}> = z.enum([
  "ok",
  "recovered",
  "failed",
  "reconnecting",
  "stale",
  "suspended",
  "probing",
  "identity_changed",
  "selected",
]);
export type CoreLogOutcome = z.infer<typeof coreLogOutcomeSchema>;

/** Single connection log entry: structured scope, stage, stable error code, duration, retry attempt, and outcome; excludes credentials, terminal content, and input. */
export const coreLogEntrySchema: z.ZodObject<{
  at: z.ZodNumber;
  kind: typeof coreLogKindSchema;
  detail: z.ZodString;
  scope: z.ZodOptional<typeof coreLogScopeSchema>;
  stage: z.ZodOptional<typeof coreLogStageSchema>;
  code: z.ZodOptional<z.ZodString>;
  durationMs: z.ZodOptional<z.ZodNumber>;
  attempt: z.ZodOptional<z.ZodNumber>;
  generation: z.ZodOptional<z.ZodNumber>;
  outcome: z.ZodOptional<typeof coreLogOutcomeSchema>;
}> = z.object({
  at: z.number().int(),
  kind: coreLogKindSchema,
  detail: z.string().max(512),
  scope: coreLogScopeSchema.optional(),
  stage: coreLogStageSchema.optional(),
  code: z.string().max(64).optional(),
  durationMs: z.number().int().nonnegative().optional(),
  attempt: z.number().int().nonnegative().optional(),
  generation: z.number().int().nonnegative().optional(),
  outcome: coreLogOutcomeSchema.optional(),
});
export type CoreLogEntry = z.infer<typeof coreLogEntrySchema>;

/** `POST /api/core/log`: chronological connection records since this Host daemon started. */
export const coreLogSchema: z.ZodObject<{ entries: z.ZodArray<typeof coreLogEntrySchema> }> =
  z.object({ entries: z.array(coreLogEntrySchema) });

/** `POST /api/companion`: who is running the active Host daemon (Desktop-hosted or CLI), PID, and start time. */
export const hostDaemonStatusSchema: typeof hostDaemonHolderSchema = hostDaemonHolderSchema;
export type HostDaemonStatus = HostDaemonHolder;

export {
  applyEnvironmentStreamEvent,
  clientTransportScopeSchema,
  coreSessionStageSchema,
  deriveScratchForegroundBusy,
  directoryFreshnessSchema,
  ENVIRONMENT_STREAM_PATH,
  environmentDirectorySchema,
  environmentSnapshotReasonSchema,
  environmentStreamEventSchema,
  localCoreConnectionStateSchema,
  localCoreStatusSchema,
  machineTargetConnectionStateSchema,
  machineTargetStatusSchema,
  normalizeMachineTargetState,
  paneStreamScopeSchema,
  projectedCoreDirectorySchema,
  projectedMachineSchema,
  projectedTerminalProgramSchema,
  projectedTerminalSchema,
  CHAT_BRIDGE_LABEL,
  CODEX_CHAT_LABEL,
  launchedWithChat,
  projectedTerminalScratchSchema,
  readEnvironmentStreamEvents,
  SCRATCH_TERMINAL_LABEL,
  scratchMetadataFromLabels,
  type ApplyEnvironmentStreamResult,
  type ClientTransportScope,
  type CoreSessionStage,
  type DirectoryFreshness,
  type EnvironmentDirectory,
  type EnvironmentProjectionState,
  type EnvironmentSnapshotReason,
  type EnvironmentStreamEvent,
  type LocalCoreConnectionState,
  type LocalCoreStatus,
  type MachineTargetConnectionState,
  type MachineTargetStatus,
  type PaneStreamScope,
  type ProjectedCoreDirectory,
  type ProjectedMachine,
  type ProjectedTerminal,
  type ProjectedTerminalProgram,
  type ProjectedTerminalScratch,
  type ScratchForegroundFacts,
} from "./environment-stream-contract.ts";
export { shownTitle } from "./shown-title.ts";

export { tabLabel, type TabLabelTerminal } from "./tab-label.ts";

export {
  ENVIRONMENT_HELLO_MAX_BYTES,
  ENVIRONMENT_HELLO_PATH,
  ENVIRONMENT_RPC_PATH,
  HOST_DAEMON_DIAGNOSTICS_FEATURE,
  OWNER_DEVICE_COMMAND_FEATURE,
  environmentHello,
  environmentHelloReplySchema,
  environmentHelloSchema,
  environmentRpcContract,
  hostDaemonDiagnosticsSchema,
  negotiateEnvironmentProtocol,
  type EnvironmentHello,
  type EnvironmentHelloReply,
  type EnvironmentProtocol,
  type EnvironmentUpdateAction,
  type HostDaemonDiagnostics,
} from "./protocol.ts";

export {
  COMPUTER_BROWSER_ROUTE,
  TERMINAL_BROWSER_ROUTE,
  computerBrowserPath,
  terminalBrowserPath,
  spaceBrowserSearch,
} from "./workbench-browser-links.ts";

export {
  computerPaletteItems,
  OPEN_COMPUTER_COMMAND,
  type ComputerPaletteEntry,
} from "./palette-items.ts";
