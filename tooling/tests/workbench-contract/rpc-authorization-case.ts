import { expect } from "@playwright/test";

import {
  decodeResponseFrame,
  DeviceAccessService,
  encodeOpenHeader,
  encodeProto,
  EnvironmentService,
  OwnerAccessService,
  StatusCode,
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

const environment = EnvironmentService.method;
const device = DeviceAccessService.method;

/** Policy of every method whose service does not use one policy for all. */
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
  // Last: it ends the session of a trusted device.
  [device.logout, RELAY_DEVICE],
  ...Object.values(OwnerAccessService.method).map((method): [ProtoMethodSpec, Policy] => [
    method,
    LOCAL_OWNER,
  ]),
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
      if (frame.kind === "trailer")
        return { status: frame.trailer.status, domainCode: frame.trailer.domainCode };
    }
    throw new Error(`${method.path} ended without a trailer.`);
  } finally {
    stream.reset();
  }
}

export const RPC_AUTHORIZATION_CASE: ContractCase = {
  id: "rpc-authorization",
  title: "生成的 RPC 服务：每个方法按声明的策略接受或拒绝每种调用方，拒绝时不等请求体",
  async run({ env }) {
    const declared = [EnvironmentService, DeviceAccessService, OwnerAccessService].flatMap(
      (service): ProtoMethodSpec[] => Object.values(service.method),
    );
    expect(new Set(POLICIES.keys())).toEqual(new Set(declared));

    for (const { kind, session } of await env.rpcCallers()) {
      try {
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
          else
            expect(
              [StatusCode.OK, StatusCode.INVALID_ARGUMENT, StatusCode.FAILED_PRECONDITION],
              label,
            ).toContain(status);
        }
      } finally {
        session.close();
      }
    }
  },
};
