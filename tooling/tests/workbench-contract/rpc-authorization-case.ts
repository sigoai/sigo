import { expect } from "@playwright/test";

import {
  BotSnapshotsService,
  BotsService,
  ComputerService,
  ConnectorsService,
  ConversationsService,
  decodeResponseFrame,
  DeviceAccessService,
  encodeOpenHeader,
  encodeProto,
  EnvironmentService,
  FilesService,
  ModelAccessService,
  OwnerAccessService,
  RemoteComputerService,
  RemoteComputerTargetService,
  RoutinesService,
  SkillsService,
  StatusCode,
  WorkspaceReplicaService,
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

const environment = EnvironmentService.method;
const device = DeviceAccessService.method;
const conversations = ConversationsService.method;
const files = FilesService.method;

function allMethods(
  service: { readonly method: Record<string, ProtoMethodSpec> },
  policy: Policy,
): [ProtoMethodSpec, Policy][] {
  return Object.values(service.method).map((method) => [method, policy]);
}

const RUNTIME_SERVICES = [
  BotsService,
  BotSnapshotsService,
  ModelAccessService,
  ConnectorsService,
  RoutinesService,
  SkillsService,
] as const;

const MIGRATED_SERVICES = [
  EnvironmentService,
  DeviceAccessService,
  OwnerAccessService,
  FilesService,
  ConversationsService,
  WorkspaceReplicaService,
  ComputerService,
  RemoteComputerService,
  RemoteComputerTargetService,
  ...RUNTIME_SERVICES,
] as const;

const RUNTIME_INTERNAL_METHODS = [
  "/sigo.runtime.v1.RuntimeInternalService/Wake",
  "/sigo.runtime.v1.RuntimeInternalService/IdleCheck",
  "/sigo.runtime.v1.RuntimeInternalService/Drain",
] as const;

/** Policy of every method of every migrated service (`device.logout` stays last). */
const POLICIES = new Map<ProtoMethodSpec, Policy>([
  [environment.hello, PUBLIC],
  [environment.status, LOCAL_OWNER],
  [environment.diagnostics, LOCAL_OWNER],
  [device.redeemGrant, RELAY_DEVICE],
  [device.redeemTicket, RELAY_DEVICE],
  [device.getApprovalStatus, RELAY_DEVICE],
  [device.listDevices, TRUSTED_RELAY_DEVICE],
  [device.setPolicy, TRUSTED_RELAY_DEVICE],
  [device.approveDevice, TRUSTED_RELAY_DEVICE],
  [device.denyDevice, TRUSTED_RELAY_DEVICE],
  [device.confirmDevice, TRUSTED_RELAY_DEVICE],
  [device.revokeDevice, TRUSTED_RELAY_DEVICE],
  ...allMethods(OwnerAccessService, LOCAL_OWNER),
  ...allMethods(FilesService, WORKBENCH),
  [conversations.channel, WORKBENCH],
  [conversations.getCallerContext, LOCAL_OWNER],
  ...allMethods(WorkspaceReplicaService, LOCAL_OWNER),
  ...allMethods(ComputerService, LOCAL_OWNER),
  ...allMethods(RemoteComputerService, LOCAL_OWNER),
  ...allMethods(RemoteComputerTargetService, TRUSTED_RELAY_DEVICE),
  ...RUNTIME_SERVICES.flatMap((service) => allMethods(service, WORKBENCH)),
  // Last: it ends the session of a trusted device.
  [device.logout, RELAY_DEVICE],
]);

/** Opens a call and returns its trailer. Without `sendRequest` the server never gets a request. */
async function trailerOf(session: Session, method: ProtoMethodSpec, sendRequest: boolean) {
  const stream = session.openStream({
    priority: "control",
    metadata: encodeOpenHeader({ method: method.path, deadlineMs: 10_000, traceId: "contract" }),
  });
  try {
    if (sendRequest) {
      await stream.send(encodeProto(method.input, {}));
      stream.close();
    }
    for await (const raw of stream.messages) {
      const frame = decodeResponseFrame(method.output, raw);
      if (frame.kind === "message" && method.methodKind === "server_streaming") {
        return { status: StatusCode.OK, domainCode: "" };
      }
      if (frame.kind === "trailer")
        return { status: frame.trailer.status, domainCode: frame.trailer.domainCode };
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
    const declared = MIGRATED_SERVICES.flatMap((service): ProtoMethodSpec[] =>
      Object.values(service.method),
    );
    expect(new Set(POLICIES.keys())).toEqual(new Set(declared));

    for (const { kind, session } of await env.rpcCallers()) {
      try {
        for (const path of RUNTIME_INTERNAL_METHODS) {
          expect(await rawTrailerOf(session, path), `${kind} ${path}`).toEqual({
            status: StatusCode.UNIMPLEMENTED,
            domainCode: "",
          });
        }
        for (const [method, policy] of POLICIES) {
          const rejection = policy[kind];
          const label = `${kind} ${method.path}`;
          if (rejection) {
            expect(await trailerOf(session, method, false), label).toEqual(rejection);
            continue;
          }
          const { status, domainCode } = await trailerOf(session, method, true);
          // Logout itself requires a session or a pending request.
          if (method === device.logout && kind === "untrusted-device")
            expect({ status, domainCode }, label).toEqual(SESSION_REQUIRED);
          // GetCallerContext passes LOCAL_OWNER auth, then requires a native Unix socket (not loopback).
          else if (method === conversations.getCallerContext && kind === "local-owner") {
            if (status === StatusCode.PERMISSION_DENIED)
              expect(domainCode, label).toBe("permission_denied");
            else expect(status, label).toBe(StatusCode.OK);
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
