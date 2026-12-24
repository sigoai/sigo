import { z } from "zod";

import {
  addDeviceCodeRedemptionSchema,
  changePolicySchema,
  channelGrantSchema,
  decideApprovalSchema,
} from "../../../contexts/access/src/contract.ts";
import {
  applyOwnerAccessAction,
  cancelAddDeviceCode,
  confirmTrustedDevice,
  decideDeviceApproval,
  getAddDeviceCodeStatus,
  issueAddDeviceCode,
  listOwnerDevices,
  listTrustedDevices,
  logOutDevice,
  revokeTrustedDevice,
  setAccessPolicy,
} from "../../../contexts/environment/src/client.ts";
import { getApprovalStatus } from "../../../contexts/environment/src/client/device-access.ts";
import {
  createDaemonRpcClient,
  DeviceAccessService,
  RedeemGrantOutcome,
  type DaemonRpcClient,
} from "../../../packages/daemon-protocol/src/index.ts";
import type { Session } from "../../../packages/secure-channel/src/index.ts";
import { rpcErrorReply, type HttpStyleReply } from "./rpc-http-reply.ts";
import { DEVICE_ACCESS_PATHS, OWNER_ACCESS_PATHS } from "./test-paths.ts";

type AccessRoute = (
  rpc: DaemonRpcClient,
  body: unknown,
  signal: AbortSignal | undefined,
) => Promise<HttpStyleReply>;

const anyBody = z.unknown();
const emptyBody = z.strictObject({});
const policyBody = changePolicySchema;
const deviceBody = decideApprovalSchema;
const codeBody = addDeviceCodeRedemptionSchema.pick({ code: true });

function route<T>(
  schema: z.ZodType<T>,
  run: (rpc: DaemonRpcClient, input: T, signal?: AbortSignal) => Promise<object>,
): AccessRoute {
  return async (rpc, body, signal) => {
    const input = schema.safeParse(body ?? {});
    if (!input.success) return { status: 400, body: { error: "invalid_request" } };
    return { status: 200, body: await run(rpc, input.data, signal) };
  };
}

/** A request that the computer does not have, or whose code does not matter. */
const unknown = (deviceId: string) => ({ deviceId, code: "", expiresAt: 0 });

function ownerAction(action: "approve" | "confirm" | "deny" | "restore" | "revoke"): AccessRoute {
  return route(deviceBody, async (rpc, { deviceId }, signal) => {
    await applyOwnerAccessAction(rpc, { action, deviceId }, signal);
    return { done: true };
  });
}

// Specs that forge grants and tickets need the raw outcome, so these two do not use the product's
// enrollment flow.
const redeemGrant: AccessRoute = async (rpc, body, signal) => {
  const input = channelGrantSchema.safeParse(body);
  if (!input.success) return { status: 400, body: { error: "invalid_request" } };
  const { grant, nonce, device } = input.data;
  const reply = await rpc.unary(
    DeviceAccessService.method.redeemGrant,
    { grant, nonce, ...(device && { device }) },
    signal && { signal },
  );
  return reply.outcome === RedeemGrantOutcome.PENDING
    ? { status: 202, body: { pending: { expiresAt: reply.pendingExpiresAtMs } } }
    : { status: 200, body: { trusted: true } };
};

const redeemCode = route(addDeviceCodeRedemptionSchema, async (rpc, { code, device }, signal) => {
  const { trusted, approval, terminalState } = await rpc.unary(
    DeviceAccessService.method.redeemAddDeviceCode,
    { code, ...(device && { device }), supportsApproval: true },
    signal && { signal },
  );
  return { trusted, ...(approval && { approval }), ...(terminalState && { terminalState }) };
});

const ACCESS_ROUTES: Readonly<Record<string, AccessRoute>> = {
  [DEVICE_ACCESS_PATHS.grant]: redeemGrant,
  [DEVICE_ACCESS_PATHS.ticket]: redeemCode,
  [DEVICE_ACCESS_PATHS.approval]: route(emptyBody, (rpc, _body, signal) =>
    getApprovalStatus(rpc, signal),
  ),
  [DEVICE_ACCESS_PATHS.devices]: route(anyBody, (rpc, _body, signal) =>
    listTrustedDevices(rpc, signal),
  ),
  [DEVICE_ACCESS_PATHS.policy]: route(policyBody, async (rpc, { policy }, signal) => {
    await setAccessPolicy(rpc, policy, signal);
    return { policy };
  }),
  [DEVICE_ACCESS_PATHS.approve]: route(deviceBody, async (rpc, { deviceId }, signal) => {
    const { approvals } = await listTrustedDevices(rpc, signal);
    const asked = approvals.find((approval) => approval.deviceId === deviceId);
    await decideDeviceApproval(rpc, asked ?? unknown(deviceId), "approve", signal);
    return { approved: true };
  }),
  [DEVICE_ACCESS_PATHS.deny]: route(deviceBody, async (rpc, { deviceId }, signal) => {
    await decideDeviceApproval(rpc, unknown(deviceId), "deny", signal);
    return { denied: true };
  }),
  [DEVICE_ACCESS_PATHS.confirm]: route(deviceBody, async (rpc, { deviceId }, signal) => {
    await confirmTrustedDevice(rpc, deviceId, signal);
    return { confirmed: true };
  }),
  [DEVICE_ACCESS_PATHS.revoke]: route(deviceBody, async (rpc, { deviceId }, signal) => {
    await revokeTrustedDevice(rpc, deviceId, signal);
    return { revoked: true };
  }),
  [DEVICE_ACCESS_PATHS.logout]: route(anyBody, async (rpc, _body, signal) => {
    await logOutDevice(rpc, signal);
    return { disconnected: true };
  }),
  [OWNER_ACCESS_PATHS.devices]: route(anyBody, (rpc, _body, signal) =>
    listOwnerDevices(rpc, signal),
  ),
  [OWNER_ACCESS_PATHS.policy]: route(policyBody, async (rpc, { policy }, signal) => {
    await applyOwnerAccessAction(rpc, { action: "policy", policy }, signal);
    return { policy };
  }),
  [OWNER_ACCESS_PATHS.approve]: ownerAction("approve"),
  [OWNER_ACCESS_PATHS.deny]: ownerAction("deny"),
  [OWNER_ACCESS_PATHS.confirm]: ownerAction("confirm"),
  [OWNER_ACCESS_PATHS.revoke]: ownerAction("revoke"),
  [OWNER_ACCESS_PATHS.restore]: ownerAction("restore"),
  [OWNER_ACCESS_PATHS.issueTicket]: route(anyBody, (rpc, _body, signal) =>
    issueAddDeviceCode(rpc, signal),
  ),
  [OWNER_ACCESS_PATHS.ticketStatus]: route(codeBody, (rpc, { code }, signal) =>
    getAddDeviceCodeStatus(rpc, code, signal),
  ),
  [OWNER_ACCESS_PATHS.cancelTicket]: route(codeBody, async (rpc, { code }, signal) => {
    await cancelAddDeviceCode(rpc, code, signal);
    return { done: true };
  }),
};

/** Answer one path-style device or Local owner Access call; undefined for any other path. */
export async function callAccessRoute(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<HttpStyleReply | undefined> {
  const run = ACCESS_ROUTES[path];
  if (!run) return undefined;
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    return await run(rpc, body, signal);
  } catch (error) {
    return rpcErrorReply(error);
  } finally {
    rpc.dispose();
  }
}
