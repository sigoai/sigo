import {
  AgentPresetAvailability,
  createProto,
  WorktreeBranchChoiceSchema,
  WorktreeBranchPlanKind,
  WorktreeBranchPlanSchema,
  WorktreeCatalogKind,
  WorktreeIntentKind,
  WorktreeOpenChoiceSchema,
  WorktreeService,
  type DaemonRpcClient,
  type GetWorktreeCatalogResponse,
  type WorktreeIntent as ProtoWorktreeIntent,
} from "@sigo/daemon-protocol";
import type {
  WorktreeBranchPlan,
  WorktreeCatalog,
  WorktreeChoice,
  WorktreeIntent,
  WorktreeSource,
} from "@sigo/environment/contract";

import type { AgentAvailability, WorktreeReceipt } from "../contract.ts";
import { decodeVersionedLayout } from "./layout-rpc.ts";

// Typed client for the checkouts of a Space and the agents its computer can start. Failures keep their
// `DaemonRpcError` domain code, for example `worktree_exists` or `invalid_branch`.

const DEADLINE_MS = 15_000;
/** Git may create a checkout before the terminal starts. */
const ENTER_DEADLINE_MS = 90_000;
const methods = WorktreeService.method;

function decodeIntent(intent: ProtoWorktreeIntent | undefined): WorktreeIntent | undefined {
  if (!intent) return undefined;
  const { kind, path } = intent;
  if (kind === WorktreeIntentKind.UNSPECIFIED) return undefined;
  if (!path) return { kind: "invalid" };
  switch (kind) {
    case WorktreeIntentKind.CONFLICT:
      return { kind: "conflict", path };
    case WorktreeIntentKind.OPEN:
      return { kind: "open", path };
    case WorktreeIntentKind.EXISTING_BRANCH:
      return { kind: "existing-branch", path };
    case WorktreeIntentKind.NEW_BRANCH:
      return { kind: "new-branch", path };
    default:
      return { kind: "invalid" };
  }
}

function decodeCatalog(reply: GetWorktreeCatalogResponse): WorktreeCatalog {
  if (reply.kind === WorktreeCatalogKind.NOT_GIT || !reply.source) return { kind: "not-git" };
  const { commonDir, checkout } = reply.source;
  const intent = decodeIntent(reply.intent);
  return {
    kind: "repository",
    source: { commonDir, checkout },
    main: reply.main,
    checkouts: reply.checkouts.map(({ path, branch, head, space }) => ({
      path,
      branch: branch ?? null,
      head: head ?? null,
      ...(space && { space: { id: space.id, name: space.name } }),
    })),
    ...(intent && { intent }),
  };
}

function encodePlanKind(kind: WorktreeBranchPlan["kind"]): WorktreeBranchPlanKind {
  switch (kind) {
    case "open":
      return WorktreeBranchPlanKind.OPEN;
    case "existing-branch":
      return WorktreeBranchPlanKind.EXISTING_BRANCH;
    case "new-branch":
      return WorktreeBranchPlanKind.NEW_BRANCH;
  }
}

function encodeChoice(choice: WorktreeChoice) {
  if (choice.kind === "open")
    return {
      case: "open" as const,
      value: createProto(WorktreeOpenChoiceSchema, { path: choice.path }),
    };
  const { branch, expected } = choice;
  return {
    case: "branch" as const,
    value: createProto(WorktreeBranchChoiceSchema, {
      branch,
      expected: createProto(WorktreeBranchPlanSchema, {
        kind: encodePlanKind(expected.kind),
        path: expected.path,
      }),
    }),
  };
}

/** List the checkouts of a Space's repository, and what entering `branch` would do. */
export async function getWorktreeCatalog(
  rpc: DaemonRpcClient,
  request: {
    readonly coreId: string;
    readonly spaceId: string;
    readonly source?: WorktreeSource | undefined;
    readonly branch?: string | undefined;
  },
  signal?: AbortSignal,
): Promise<WorktreeCatalog> {
  const { coreId, spaceId, source, branch } = request;
  const reply = await rpc.unary(
    methods.getWorktreeCatalog,
    { coreId, spaceId, ...(source && { source }), ...(branch !== undefined && { branch }) },
    { deadlineMs: DEADLINE_MS, ...(signal && { signal }) },
  );
  return decodeCatalog(reply);
}

/** Open a checkout in its Space, creating the checkout and the Space when they do not exist. */
export async function enterWorktree(
  rpc: DaemonRpcClient,
  request: {
    readonly coreId: string;
    readonly spaceId: string;
    readonly source: WorktreeSource;
    readonly choice: WorktreeChoice;
  },
  signal?: AbortSignal,
): Promise<WorktreeReceipt> {
  const { coreId, spaceId, source, choice } = request;
  const reply = await rpc.unary(
    methods.enterWorktree,
    { coreId, spaceId, source, choice: encodeChoice(choice) },
    { deadlineMs: ENTER_DEADLINE_MS, ...(signal && { signal }) },
  );
  return {
    spaceId: reply.spaceId,
    checkout: reply.checkout,
    snapshot: decodeVersionedLayout({
      version: reply.snapshotVersion,
      ...(reply.snapshotValueJson && { valueJson: reply.snapshotValueJson }),
    }),
  };
}

function decodeAvailability(value: AgentPresetAvailability): "available" | "missing" {
  return value === AgentPresetAvailability.AVAILABLE ? "available" : "missing";
}

/** Which agents the computer or remote machine running `coreId` has installed. */
export async function getAgentAvailability(
  rpc: DaemonRpcClient,
  coreId: string,
  signal?: AbortSignal,
): Promise<AgentAvailability> {
  const reply = await rpc.unary(
    methods.getAgentAvailability,
    { coreId },
    { deadlineMs: DEADLINE_MS, ...(signal && { signal }) },
  );
  return {
    claude: decodeAvailability(reply.claude),
    codex: decodeAvailability(reply.codex),
    opencode: decodeAvailability(reply.opencode),
    antigravity: decodeAvailability(reply.antigravity),
    pi: decodeAvailability(reply.pi),
  };
}
