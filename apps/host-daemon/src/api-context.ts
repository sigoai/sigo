import type {
  ApprovalStatus,
  ChannelGrant,
  ChannelTicket,
  DeviceProof,
  GrantRejection,
  TicketRejection,
} from "@sigo/access/contract";
import type { BotService } from "@sigo/bots/server";
import type { ConnectorService } from "@sigo/connectors/server";
import type { HostDaemonStatus } from "@sigo/environment/contract";
import type { CoreChoice, CoreLog } from "@sigo/environment/server";
import type { ModelAccessService } from "@sigo/model-access/server";
import type { PushRegistrationForGatewayInput } from "@sigo/notifications/contract";
import type { InboxMarks, InboxSource, Notifications } from "@sigo/notifications/server";
import type { RoutineService } from "@sigo/routines/server";
import type { SkillService } from "@sigo/skills/server";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import type { TerminalTarget } from "@sigo/terminals/server";

import type { AccessAuthority } from "./access-authority.ts";
import type { AccountLinker } from "./account-link.ts";
import type { BotSnapshotPublisher } from "./bot-snapshots.ts";
import type { CodingPlanSignIn } from "./coding-plan-sign-in.ts";
import type { ApiRequest, ApiResponse } from "./http-io.ts";
import type { LivePreviewBroker } from "./live-preview.ts";
import type { OperationApprovals } from "./operation-approvals.ts";
import type { OwnerAccessOptions } from "./owner-access.ts";
import type { TerminalDataChannels } from "./terminal-data-channel.ts";
import type { WorkbenchAccess, WorkbenchOptions } from "./workbench.ts";

// Host daemon API wiring parameters, authenticated callers, and route table shape (ADR-0014).
// Each row in the route table is one path with per-caller handlers; when a caller kind has no handler, it falls back to `otherCaller`.

/** Local environment runtime state (SIGO-165): core choice, connection log, and Host daemon status; open to Local owner only. */
export interface LocalRuntime {
  core: CoreChoice;
  coreLog: CoreLog;
  hostDaemon: HostDaemonStatus;
}

export interface ApiOptions extends WorkbenchOptions, BotRuntimeApiOptions {
  access: AccessAuthority;
  terminalDataChannels?: TerminalDataChannels;
  origin: URL;
  notifications: Notifications;
  registerPush(
    session: string,
    proof: DeviceProof,
    registration: PushRegistrationForGatewayInput,
  ): boolean | Promise<boolean>;
  registerChannelPush(
    deviceId: string,
    registration: PushRegistrationForGatewayInput,
  ): boolean | Promise<boolean>;
  /** Agent projection overlaid with Inbox marks: read by both Inbox list and Inbox stream. */
  inbox: InboxSource;
  operationApprovals: OperationApprovals;
  /** Environment-side Inbox marks (read, snooze, mute). */
  marks: InboxMarks;
  /** Aborts open core streams (observe, take control, document) on core switch; returns an unwatch callback. */
  watchCore: (controller: AbortController) => () => void;
  /** Handoff reporting: last focused Terminal and computer away state from Local owner (desktop); only Local owner may report. */
  handoff: {
    focus(target: TerminalTarget | null, since: number): void;
    presence(away: boolean, at: number): void;
  };
  /** Local owner links this computer to an Account (local page uses device code; desktop passes its own Account session). */
  accountLink: AccountLinker;
  localRuntime: LocalRuntime;
  /** Local owner "Add phone": issues an AddDeviceTicket (`/api/access/tickets/issue`). */
  issueTicket: OwnerAccessOptions["issueTicket"];
}

export interface BotRuntimeApiOptions {
  environmentId: string;
  /** Authoritative Bot domain service backed by `bots.sqlite`, `SOUL.md`/`MEMORY.md`, and `BrainEnginePort`. */
  bots: BotService;
  /** Authenticated Live Preview grant & proxy broker for Delivery evidence previews (SIGO-373). */
  livePreview: LivePreviewBroker;
  /** Authoritative Skills domain service (`SKILL.md`, Official skills, checkout discovery, taint lineage). */
  skills: SkillService;
  /** External Connectors service (`conn_*` tables, envelope-encrypted credentials, per-Bot grants, frozen MCP manifests). */
  connectors: ConnectorService;
  /** Environment-scoped model credentials, CLI detection, slots, and quota window service (`@sigo/model-access`). */
  modelAccess: ModelAccessService;
  /** Opens the terminal that signs in to a coding plan and refreshes discovery when it exits (ADR-0057). */
  codingPlanSignIn: CodingPlanSignIn;
  /** Standing Routines service (`Schedule`, deterministic hysteresis `Condition`, and sealed `Webhook` triggers). */
  routines: RoutineService;
  /** End-to-end encrypted zero-wake presence & read snapshot publisher (ADR-0030, SIGO-379). */
  botSnapshots: BotSnapshotPublisher;
  /** Runs multi-context Bot migration writes atomically inside a single `bots.sqlite` transaction. */
  runBotMigrationTransaction: <T>(fn: (tx: SqliteExecutor) => T) => T;
}

/** Local owner: session exchanged with local credentials by the local browser or desktop main process; full permissions, shown as "This computer" when taking control. */
export interface OwnerCaller {
  kind: "owner";
  session: string;
  active: () => boolean;
}

/**
 * Transport-authenticated caller (ADR-0014): handlers determine holder and permissions from this without knowing the transport.
 * - `owner`: Local owner;
 * - `device`: Trusted device arriving through the Relay tunnel; session and proof are still verified by Access (a session may not exist yet, e.g. before onboarding).
 */
export interface ChannelCaller {
  kind: "channel";
  /** Unique scope for Terminal control, including multiple channels from the same device. */
  scope: string;
  deviceId: string;
  publicKey: string;
  lifetime: AbortSignal;
  active(): boolean;
  deviceName(): string | null | undefined;
  redeemGrant(
    input: ChannelGrant,
    signal: AbortSignal,
  ): Promise<GrantRejection | { pending: { expiresAt: number } } | { trusted: true }>;
  redeemTicket(input: ChannelTicket, signal: AbortSignal): Promise<TicketRejection | "trusted">;
  approvalStatus(): Promise<ApprovalStatus>;
  cancelPendingApproval(): Promise<boolean>;
  disconnect(): void;
}

export type ApiCaller = OwnerCaller | { kind: "device" } | ChannelCaller;

/** Per-request routing context. */
interface RouteContext {
  request: ApiRequest;
  response: ApiResponse;
  options: ApiOptions;
  /** Request path (matches the route table key). */
  path: string;
}

export interface OwnerContext extends RouteContext {
  caller: OwnerCaller;
  /** Local owner's workbench access (control scope, holder, lifecycle). */
  access: WorkbenchAccess;
}

export interface DeviceContext extends RouteContext {
  /** AccessSession token carried by the request; absent before onboarding. */
  session: string | undefined;
  channel?: ChannelCaller;
  /** Writes back the AccessSession cookie (clears it when `maxAge` is 0). */
  setSession: (token: string, maxAge: number) => void;
}

export type OwnerHandler = (context: OwnerContext) => Promise<void>;
export type DeviceHandler = (context: DeviceContext) => Promise<void>;

/**
 * A row in the route table. When a caller kind has no handler:
 * - `refuse` (default): 403 `owner_only` / `device_only`;
 * - `unknown`: treat as nonexistent and fall through to workbench APIs (returns 404 `not_found`).
 */
export interface ApiRoute {
  owner?: OwnerHandler;
  device?: DeviceHandler;
  otherCaller?: "refuse" | "unknown";
  maxBodyBytes?: number;
  /** Replay-safe subscription with a bounded first-flight request. */
  early?: "subscribe";
}

/** Local owner's workbench access: requires no device proof, shows "This computer" on Take control, and closes streams when the session ends (Host daemon stops) or core changes. */
export function ownerAccess(
  caller: OwnerCaller,
  options: Pick<ApiOptions, "watchCore">,
): WorkbenchAccess {
  return {
    // Each redemption creates a distinct session: separate tabs and windows take control independently and see each other as "This computer".
    controlScopeId: `owner:${caller.session}`,
    holder: () => ({ kind: "computer" }),
    active: caller.active,
    mayControl: caller.active,
    authorize: () => undefined,
    watch: options.watchCore,
  };
}
