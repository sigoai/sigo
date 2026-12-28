import { expect } from "@playwright/test";

import * as daemonProtocol from "../../../packages/daemon-protocol/src/index.ts";
import {
  AgentService,
  BotSnapshotsService,
  BotsService,
  TasksService,
  ChatAppsService,
  ChatService,
  ConnectorsService,
  ConversationsService,
  CoreManagementService,
  decodeResponseFrame,
  DeviceAccessService,
  encodeOpenHeader,
  encodeProto,
  EnvironmentService,
  EnvironmentStreamService,
  ExplainerPublicationService,
  ExplainerService,
  FilesService,
  InboxService,
  LayoutService,
  LivePreviewService,
  ModelAccessService,
  NativeExplainerService,
  NotificationsService,
  OwnerAccessService,
  PeerEnvironmentService,
  PeerEnvironmentTargetService,
  RoutinesService,
  SkillsService,
  SourceComparisonService,
  StatusCode,
  TerminalDirectoryService,
  TerminalService,
  WorkbenchService,
  WorkspaceReplicaService,
  WorkspaceTaskService,
  WorktreeService,
  type ProtoMethodSpec,
} from "../../../packages/daemon-protocol/src/index.ts";
import type { Session } from "../../../packages/secure-channel/src/index.ts";
import type { ContractCase } from "./cases.ts";
import type { RpcCallerKind } from "./harness.ts";

// Declarative authorization of the generated services (ADR-0081 section 4). The expected outcomes
// below come from the ADR, not from the options in the .proto files.

interface Rejection {
  status: StatusCode;
  domainCode: string;
}

const OWNER_ONLY: Rejection = { status: StatusCode.PERMISSION_DENIED, domainCode: "owner_only" };
const DEVICE_ONLY: Rejection = { status: StatusCode.PERMISSION_DENIED, domainCode: "device_only" };
const SESSION_REQUIRED: Rejection = {
  status: StatusCode.UNAUTHENTICATED,
  domainCode: "session_required",
};

/** The rejection of each caller kind. A missing kind passes the policy. */
type Policy = Partial<Record<RpcCallerKind, Rejection>>;

const PUBLIC: Policy = {};
const LOCAL_OWNER: Policy = { "trusted-device": OWNER_ONLY, "untrusted-device": OWNER_ONLY };
const RELAY_DEVICE: Policy = { "local-owner": DEVICE_ONLY };
const TRUSTED_RELAY_DEVICE: Policy = {
  "local-owner": DEVICE_ONLY,
  "untrusted-device": SESSION_REQUIRED,
};
const WORKBENCH: Policy = { "untrusted-device": SESSION_REQUIRED };

const RUNTIME_SERVICES = [
  BotsService,
  TasksService,
  ChatAppsService,
  BotSnapshotsService,
  LivePreviewService,
  ModelAccessService,
  ConnectorsService,
  RoutinesService,
  SkillsService,
] as const;

const MIGRATED_SERVICES = [
  EnvironmentService,
  EnvironmentStreamService,
  CoreManagementService,
  DeviceAccessService,
  OwnerAccessService,
  FilesService,
  SourceComparisonService,
  ChatService,
  ConversationsService,
  NativeExplainerService,
  ExplainerPublicationService,
  ExplainerService,
  WorkspaceReplicaService,
  WorkspaceTaskService,
  PeerEnvironmentService,
  PeerEnvironmentTargetService,
  TerminalService,
  TerminalDirectoryService,
  LayoutService,
  WorktreeService,
  WorkbenchService,
  InboxService,
  NotificationsService,
  AgentService,
  ...RUNTIME_SERVICES,
] as const;

const RUNTIME_INTERNAL_METHODS = [
  "/sigo.runtime.v1.RuntimeHostService/QueueWorkspaceWork",
  "/sigo.runtime.v1.RuntimeHostService/CheckWorkspaceWork",
  "/sigo.runtime.v1.RuntimeHostService/GetLinkedIdentity",
  "/sigo.runtime.v1.RuntimeHostService/AuthorizeRelayRequest",
  "/sigo.runtime.v1.RuntimeHostService/GetSavedCoreSocket",
  "/sigo.runtime.v1.RuntimeInternalService/StartWorkspaceTask",
  "/sigo.runtime.v1.RuntimeInternalService/Wake",
  "/sigo.runtime.v1.RuntimeInternalService/IdleCheck",
  "/sigo.runtime.v1.RuntimeInternalService/Drain",
  "/sigo.runtime.v1.RuntimeInternalService/WebhookDeliver",
  "/sigo.runtime.v1.RuntimeInternalService/RelaySync",
  "/sigo.runtime.v1.RuntimeInternalService/PrepareLivePreview",
  "/sigo.runtime.v1.RuntimeInternalService/FlushSnapshots",
  "/sigo.runtime.v1.RuntimeInternalService/BotEvents",
  "/sigo.runtime.v1.RuntimeInternalService/WatchRuntimeState",
] as const;

/**
 * What the Runtime calls on the Host daemon. A local owner passes the policy, and the service then
 * refuses every process but the Runtime (`foreman_daemon.rs`).
 */
const RUNTIME_ONLY_METHODS = [
  "/sigo.runtime.v1.AttemptTerminalService/WatchAttempt",
  "/sigo.runtime.v1.AttemptTerminalService/LookAtAttempt",
  "/sigo.runtime.v1.AttemptTerminalService/SendToAttempt",
  "/sigo.runtime.v1.AttemptTerminalService/AnswerAttempt",
] as const;

function allMethods(
  service: { readonly method: Record<string, ProtoMethodSpec> },
  policy: Policy,
): [ProtoMethodSpec, Policy][] {
  return Object.values(service.method).map((method) => [method, policy]);
}

const environment = EnvironmentService.method;
const device = DeviceAccessService.method;
const conversations = ConversationsService.method;
const nativeExplainer = NativeExplainerService.method;
const explainerPublication = ExplainerPublicationService.method;
const explainer = ExplainerService.method;
const files = FilesService.method;
const sourceComparison = SourceComparisonService.method;
const terminal = TerminalService.method;
const directory = TerminalDirectoryService.method;
const notifications = NotificationsService.method;

/** Local-owner RPCs that additionally require a native Unix socket (not loopback WS). */
const NATIVE_UNIX_ONLY_METHODS = new Set<ProtoMethodSpec>([
  WorkspaceTaskService.method.startTask,
  conversations.getCallerContext,
  explainerPublication.submitPublication,
  nativeExplainer.execute,
  explainer.answer,
]);

/** Workbench RPCs that additionally reject native Unix socket callers (loopback or Relay only). */
const HUMAN_WORKBENCH_ORIGIN_METHODS = new Set<ProtoMethodSpec>([
  explainerPublication.getPublicationConsent,
  explainerPublication.decidePublicationConsent,
]);

/** Policy of every method of every public service (`device.logout` stays last). */
const POLICIES = new Map<ProtoMethodSpec, Policy>([
  [environment.hello, PUBLIC],
  [environment.ping, PUBLIC],
  [environment.status, LOCAL_OWNER],
  [environment.watchActivity, LOCAL_OWNER],
  [environment.diagnostics, LOCAL_OWNER],
  [environment.prepareRestart, LOCAL_OWNER],
  [environment.mutateEnvironment, LOCAL_OWNER],
  [environment.refreshLink, LOCAL_OWNER],
  [environment.requestUpdate, TRUSTED_RELAY_DEVICE],
  [environment.watchUpdateRequests, LOCAL_OWNER],
  [environment.reportUpdate, LOCAL_OWNER],
  ...allMethods(EnvironmentStreamService, WORKBENCH),
  ...allMethods(CoreManagementService, LOCAL_OWNER),
  [device.redeemGrant, RELAY_DEVICE],
  [device.redeemAddDeviceCode, RELAY_DEVICE],
  [device.getApprovalStatus, RELAY_DEVICE],
  [device.listDevices, TRUSTED_RELAY_DEVICE],
  [device.setPolicy, TRUSTED_RELAY_DEVICE],
  [device.approveDevice, TRUSTED_RELAY_DEVICE],
  [device.denyDevice, TRUSTED_RELAY_DEVICE],
  [device.confirmDevice, TRUSTED_RELAY_DEVICE],
  [device.revokeDevice, TRUSTED_RELAY_DEVICE],
  ...allMethods(OwnerAccessService, LOCAL_OWNER),
  ...allMethods(FilesService, WORKBENCH),
  [sourceComparison.authorizeFollowUp, TRUSTED_RELAY_DEVICE],
  [sourceComparison.probeFollowUpResponder, WORKBENCH],
  [sourceComparison.compareSources, WORKBENCH],
  [sourceComparison.readSourceDiff, WORKBENCH],
  ...allMethods(ChatService, WORKBENCH),
  [conversations.getCallerContext, LOCAL_OWNER],
  ...allMethods(NativeExplainerService, LOCAL_OWNER),
  [explainerPublication.submitPublication, LOCAL_OWNER],
  [explainerPublication.getPublicationConsent, WORKBENCH],
  [explainerPublication.decidePublicationConsent, WORKBENCH],
  ...allMethods(ExplainerService, LOCAL_OWNER),
  ...allMethods(WorkspaceReplicaService, LOCAL_OWNER),
  ...allMethods(WorkspaceTaskService, LOCAL_OWNER),
  ...allMethods(PeerEnvironmentService, LOCAL_OWNER),
  ...allMethods(PeerEnvironmentTargetService, TRUSTED_RELAY_DEVICE),
  [terminal.sendInput, LOCAL_OWNER],
  [terminal.execProgram, LOCAL_OWNER],
  [directory.listDirectory, WORKBENCH],
  [directory.rerunTerminal, WORKBENCH],
  [directory.endTerminal, WORKBENCH],
  [directory.reconnectMachine, WORKBENCH],
  [directory.removeMachine, WORKBENCH],
  [directory.readFinishedScreen, WORKBENCH],
  [directory.readTerminalPreviews, WORKBENCH],
  [directory.streamTerminalPreviews, WORKBENCH],
  [directory.stageScreenshot, LOCAL_OWNER],
  ...allMethods(LayoutService, WORKBENCH),
  ...allMethods(WorktreeService, WORKBENCH),
  ...allMethods(WorkbenchService, WORKBENCH),
  ...allMethods(InboxService, WORKBENCH),
  [notifications.registerPush, TRUSTED_RELAY_DEVICE],
  [notifications.openInboxFromPush, WORKBENCH],
  [notifications.reportHandoffFocus, LOCAL_OWNER],
  [notifications.reportHandoffPresence, LOCAL_OWNER],
  ...allMethods(AgentService, LOCAL_OWNER),
  ...RUNTIME_SERVICES.flatMap((service) => allMethods(service, WORKBENCH)),
  // Last: it ends the session of a trusted device.
  [device.logout, RELAY_DEVICE],
]);

/**
 * Methods whose empty request would mutate daemon lifecycle when authorized. Sending malformed
 * protobuf proves authorization and capability revalidation passed (decode fails with
 * `INVALID_ARGUMENT`) without restarting the test daemon.
 */
const MALFORMED_ON_ALLOW = new Set<ProtoMethodSpec>([
  environment.prepareRestart,
  // It opens the Sigo app of this computer.
  environment.requestUpdate,
  // Sends nothing until a device asks for an update.
  environment.watchUpdateRequests,
]);

type RequestMode = "none" | "empty" | "malformed";

/** Opens a call and returns its trailer (or OK once a server-streaming call emits its first frame). */
async function trailerOf(session: Session, method: ProtoMethodSpec, mode: RequestMode) {
  const stream = session.openStream({
    priority: "control",
    metadata: encodeOpenHeader({ method: method.path, deadlineMs: 10_000, traceId: "contract" }),
  });
  try {
    if (mode === "empty") {
      await stream.send(encodeProto(method.input, {}));
      stream.close();
    } else if (mode === "malformed") {
      await stream.send(new Uint8Array([0xff, 0xff]));
      stream.close();
    }
    for await (const raw of stream.messages) {
      const frame = decodeResponseFrame(method.output, raw);
      if (frame.kind === "message" && method.methodKind === "server_streaming") {
        return { status: StatusCode.OK, domainCode: "" };
      }
      if (frame.kind === "trailer")
        return { status: frame.trailer.status, domainCode: frame.trailer.domainCode };
      if (mode !== "none" && method.methodKind === "server_streaming")
        return { status: StatusCode.OK, domainCode: "" };
    }
    throw new Error(`${method.path} ended without a trailer.`);
  } finally {
    stream.reset();
  }
}

/** Opens an unmounted path without sending a request and returns its rejection trailer. */
async function rawTrailerOf(session: Session, path: string) {
  const stream = session.openStream({
    priority: "control",
    metadata: encodeOpenHeader({ method: path, deadlineMs: 10_000, traceId: "contract" }),
  });
  try {
    for await (const raw of stream.messages) {
      const frame = decodeResponseFrame(environment.hello.output, raw);
      if (frame.kind === "trailer")
        return { status: frame.trailer.status, domainCode: frame.trailer.domainCode };
    }
    throw new Error(`${path} ended without a trailer.`);
  } finally {
    stream.reset();
  }
}

export const RPC_AUTHORIZATION_CASE: ContractCase = {
  id: "rpc-authorization",
  title: "生成的 RPC 服务：每个方法按声明的策略接受或拒绝每种调用方，拒绝时不等请求体",
  async run({ env }) {
    // Every exported Protobuf service must be covered by the declarative auth matrix.
    const exportedServiceNames = Object.values<unknown>(daemonProtocol).flatMap((value) =>
      typeof value === "object" &&
      value !== null &&
      "typeName" in value &&
      "method" in value &&
      "desc" in value &&
      typeof value.typeName === "string"
        ? [value.typeName]
        : [],
    );
    expect(new Set(MIGRATED_SERVICES.map((service) => service.typeName))).toEqual(
      new Set(exportedServiceNames),
    );

    const declared = MIGRATED_SERVICES.flatMap((service): ProtoMethodSpec[] =>
      Object.values(service.method),
    );
    // Compare paths: printing the difference of two descriptor sets runs out of memory.
    expect([...POLICIES.keys()].map(({ path }) => path).sort()).toEqual(
      declared.map(({ path }) => path).sort(),
    );
    // All 5 external AuthPolicy levels must be exercised, plus AUTH_POLICY_INTERNAL_RUNTIME below.
    const coveredPolicies = new Set(POLICIES.values());
    for (const policy of [PUBLIC, LOCAL_OWNER, RELAY_DEVICE, TRUSTED_RELAY_DEVICE, WORKBENCH]) {
      expect(coveredPolicies.has(policy)).toBe(true);
    }

    for (const { kind, session } of await env.rpcCallers()) {
      try {
        for (const path of RUNTIME_INTERNAL_METHODS) {
          expect(await rawTrailerOf(session, path), `${kind} ${path}`).toEqual({
            status: StatusCode.UNIMPLEMENTED,
            domainCode: "",
          });
        }
        for (const path of kind === "local-owner" ? [] : RUNTIME_ONLY_METHODS)
          expect(await rawTrailerOf(session, path), `${kind} ${path}`).toEqual(OWNER_ONLY);
        for (const [method, policy] of POLICIES) {
          const rejection = policy[kind];
          const label = `${kind} ${method.path}`;
          if (rejection) {
            expect(await trailerOf(session, method, "none"), label).toEqual(rejection);
            continue;
          }
          const mode: RequestMode = MALFORMED_ON_ALLOW.has(method) ? "malformed" : "empty";
          const { status, domainCode } = await trailerOf(session, method, mode);
          // Logout itself requires a session or a pending request.
          if (method === device.logout && kind === "untrusted-device")
            expect({ status, domainCode }, label).toEqual(SESSION_REQUIRED);
          // Native Unix-only RPCs pass LOCAL_OWNER auth, then reject loopback with permission_denied.
          else if (NATIVE_UNIX_ONLY_METHODS.has(method) && kind === "local-owner") {
            if (status === StatusCode.PERMISSION_DENIED)
              expect(domainCode, label).toBe("permission_denied");
            else
              expect(
                [StatusCode.OK, StatusCode.INVALID_ARGUMENT, StatusCode.FAILED_PRECONDITION],
                label,
              ).toContain(status);
          }
          // Human-workbench consent RPCs pass WORKBENCH auth, then reject native Unix socket callers.
          else if (HUMAN_WORKBENCH_ORIGIN_METHODS.has(method) && kind === "local-owner") {
            if (status === StatusCode.PERMISSION_DENIED)
              expect(domainCode, label).toBe("permission_denied");
            else expect([StatusCode.OK, StatusCode.INVALID_ARGUMENT], label).toContain(status);
          } else if (method === files.openRootForFile || method === files.openRootForSpace)
            expect({ status, domainCode }, label).toEqual({
              status: StatusCode.NOT_FOUND,
              domainCode: "root_not_found",
            });
          else
            expect(
              [
                StatusCode.OK,
                StatusCode.INVALID_ARGUMENT,
                StatusCode.NOT_FOUND,
                StatusCode.FAILED_PRECONDITION,
              ],
              label,
            ).toContain(status);
        }
      } finally {
        session.close();
      }
    }
  },
};
