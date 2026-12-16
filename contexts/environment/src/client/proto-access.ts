import {
  channelGrantSchema,
  channelTicketSchema,
  changePolicySchema,
  confirmDeviceSchema,
  decideApprovalSchema,
  DEVICE_ACCESS_PATHS,
  OWNER_ACCESS_PATHS,
  ownerDeviceActionSchema,
  ownerPolicySchema,
  ownerTicketSchema,
  revokeDeviceSchema,
  type OwnerDevices,
  type TrustedDevices,
} from "@sigo/access/contract";
import {
  CoreManagementService,
  createDaemonRpcClient,
  DeviceAccessService,
  OwnerAccessService,
  RedeemGrantOutcome,
  TerminalService,
} from "@sigo/daemon-protocol";
import type { Session } from "@sigo/secure-channel";

import {
  ACCOUNT_LINK_PATH,
  ACCOUNT_LINK_STATUS_PATH,
  accountLinkRequestSchema,
} from "../contract.ts";
import {
  decodeProtoAccountLinkStatus,
  mapApprovalState,
  mapPendingApproval,
  mapProtoAccessError,
  mapTicketState,
  mapTrustedDevice,
  type ProtoHttpReply,
} from "./proto-access-mappers.ts";

export {
  decodeProtoAccountLinkStatus,
  mapPendingApproval,
  mapProtoAccessError,
  mapTicketState,
  mapTrustedDevice,
  type ProtoHttpReply,
} from "./proto-access-mappers.ts";

const PROTO_ACCESS_AND_CATALOG_PATHS = new Set<string>([
  "/api/terminals",
  ACCOUNT_LINK_PATH,
  ACCOUNT_LINK_STATUS_PATH,
  ...Object.values(DEVICE_ACCESS_PATHS),
  ...Object.values(OWNER_ACCESS_PATHS),
]);

function callOpts(signal?: AbortSignal) {
  return {
    ...(signal && { signal }),
    deadlineMs: 15_000,
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether `path` is handled by SIGO-838 Access or Terminal catalog Protobuf RPCs. */
export function isProtoAccessOrCatalogPath(path: string): boolean {
  return PROTO_ACCESS_AND_CATALOG_PATHS.has(path);
}

/**
 * Dispatch an Access or `/api/terminals` HTTP-equivalent route over an active mux `Session`
 * using the generated `@sigo/daemon-protocol` client.
 */
export async function callProtoAccessOrCatalogRoute(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<ProtoHttpReply | undefined> {
  if (!isProtoAccessOrCatalogPath(path)) return undefined;
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  const opts = callOpts(signal);
  try {
    if (path === "/api/terminals") {
      const catalog = await rpc.unary(TerminalService.method.listCatalog, {}, opts);
      return {
        status: 200,
        body: {
          environmentId: catalog.environmentId,
          name: catalog.name,
          cores: catalog.targets.map((target) => ({
            coreId: target.id,
            name: target.name,
            terminals: target.terminals.map((terminal) => ({
              address: terminal.address,
              name: terminal.name || null,
              title: terminal.title,
              state:
                terminal.state === "finished" || terminal.state === "exited" ? "finished" : "live",
            })),
          })),
        },
      };
    }

    if (path === ACCOUNT_LINK_STATUS_PATH) {
      const reply = await rpc.unary(CoreManagementService.method.getAccountLinkStatus, {}, opts);
      return { status: 200, body: decodeProtoAccountLinkStatus(reply.linked, reply.login) };
    }

    if (path === ACCOUNT_LINK_PATH) {
      const parsed = accountLinkRequestSchema.safeParse(body);
      if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
      const reply = await rpc.unary(
        CoreManagementService.method.linkAccount,
        {
          service: parsed.data.service,
          ...(parsed.data.bearer !== undefined ? { bearer: parsed.data.bearer } : {}),
        },
        opts,
      );
      return { status: 200, body: decodeProtoAccountLinkStatus(reply.linked, reply.login) };
    }

    switch (path) {
      case DEVICE_ACCESS_PATHS.grant: {
        const parsed = channelGrantSchema.safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        const reply = await rpc.unary(
          DeviceAccessService.method.redeemGrant,
          {
            grant: parsed.data.grant,
            nonce: parsed.data.nonce,
            ...(parsed.data.device && {
              device: { name: parsed.data.device.name, kind: parsed.data.device.kind },
            }),
          },
          opts,
        );
        if (reply.outcome === RedeemGrantOutcome.PENDING) {
          return { status: 202, body: { pending: { expiresAt: reply.pendingExpiresAtMs } } };
        }
        return { status: 200, body: { trusted: true } };
      }

      case DEVICE_ACCESS_PATHS.ticket: {
        const parsed = channelTicketSchema.safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        const reply = await rpc.unary(
          DeviceAccessService.method.redeemTicket,
          {
            ticket: parsed.data.ticket,
            ...(parsed.data.device && {
              device: { name: parsed.data.device.name, kind: parsed.data.device.kind },
            }),
          },
          opts,
        );
        return { status: 200, body: { trusted: reply.trusted } };
      }

      case DEVICE_ACCESS_PATHS.approval: {
        if (!isPlainRecord(body ?? {}) || Object.keys(body ?? {}).length > 0) {
          return { status: 400, body: { error: "invalid_request" } };
        }
        const reply = await rpc.unary(DeviceAccessService.method.getApprovalStatus, {}, opts);
        return { status: 200, body: mapApprovalState(reply.state, reply.expiresAtMs) };
      }

      case DEVICE_ACCESS_PATHS.devices: {
        const reply = await rpc.unary(DeviceAccessService.method.listDevices, {}, opts);
        const result: TrustedDevices = {
          currentDeviceId: reply.currentDeviceId,
          devices: reply.devices.map(mapTrustedDevice),
          policy: reply.policy === "approve" ? "approve" : "trust",
          approvals: reply.approvals.map(mapPendingApproval),
        };
        return { status: 200, body: result };
      }

      case DEVICE_ACCESS_PATHS.policy: {
        const parsed = changePolicySchema.pick({ policy: true }).safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        const reply = await rpc.unary(
          DeviceAccessService.method.setPolicy,
          { policy: parsed.data.policy },
          opts,
        );
        return { status: 200, body: { policy: reply.policy } };
      }

      case DEVICE_ACCESS_PATHS.approve: {
        const parsed = decideApprovalSchema.pick({ deviceId: true }).strict().safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        const reply = await rpc.unary(
          DeviceAccessService.method.approveDevice,
          { deviceId: parsed.data.deviceId },
          opts,
        );
        return { status: 200, body: { approved: reply.approved } };
      }

      case DEVICE_ACCESS_PATHS.deny: {
        const parsed = decideApprovalSchema.pick({ deviceId: true }).strict().safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        const reply = await rpc.unary(
          DeviceAccessService.method.denyDevice,
          { deviceId: parsed.data.deviceId },
          opts,
        );
        return { status: 200, body: { denied: reply.denied } };
      }

      case DEVICE_ACCESS_PATHS.confirm: {
        const parsed = confirmDeviceSchema.pick({ deviceId: true }).safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        const reply = await rpc.unary(
          DeviceAccessService.method.confirmDevice,
          { deviceId: parsed.data.deviceId },
          opts,
        );
        return { status: 200, body: { confirmed: reply.confirmed } };
      }

      case DEVICE_ACCESS_PATHS.revoke: {
        const parsed = revokeDeviceSchema.pick({ deviceId: true }).safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        const reply = await rpc.unary(
          DeviceAccessService.method.revokeDevice,
          { deviceId: parsed.data.deviceId },
          opts,
        );
        return { status: 200, body: { revoked: reply.revoked } };
      }

      case DEVICE_ACCESS_PATHS.logout: {
        const reply = await rpc.unary(DeviceAccessService.method.logout, {}, opts);
        return { status: 200, body: { disconnected: reply.disconnected } };
      }

      case OWNER_ACCESS_PATHS.devices: {
        const reply = await rpc.unary(OwnerAccessService.method.listOwnerDevices, {}, opts);
        const result: OwnerDevices = {
          policy: reply.policy === "approve" ? "approve" : "trust",
          approvals: reply.approvals.map(mapPendingApproval),
          devices: reply.devices.map(mapTrustedDevice),
          revoked: reply.revoked.map((r) => ({ id: r.id, revokedAt: r.revokedAtMs })),
        };
        return { status: 200, body: result };
      }

      case OWNER_ACCESS_PATHS.policy: {
        const parsed = ownerPolicySchema.safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        const reply = await rpc.unary(
          OwnerAccessService.method.setOwnerPolicy,
          { policy: parsed.data.policy },
          opts,
        );
        return { status: 200, body: { policy: reply.policy } };
      }

      case OWNER_ACCESS_PATHS.approve: {
        const parsed = ownerDeviceActionSchema.safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        await rpc.unary(
          OwnerAccessService.method.approveOwnerDevice,
          { deviceId: parsed.data.deviceId },
          opts,
        );
        return { status: 200, body: { done: true } };
      }

      case OWNER_ACCESS_PATHS.deny: {
        const parsed = ownerDeviceActionSchema.safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        await rpc.unary(
          OwnerAccessService.method.denyOwnerDevice,
          { deviceId: parsed.data.deviceId },
          opts,
        );
        return { status: 200, body: { done: true } };
      }

      case OWNER_ACCESS_PATHS.confirm: {
        const parsed = ownerDeviceActionSchema.safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        await rpc.unary(
          OwnerAccessService.method.confirmOwnerDevice,
          { deviceId: parsed.data.deviceId },
          opts,
        );
        return { status: 200, body: { done: true } };
      }

      case OWNER_ACCESS_PATHS.revoke: {
        const parsed = ownerDeviceActionSchema.safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        await rpc.unary(
          OwnerAccessService.method.revokeOwnerDevice,
          { deviceId: parsed.data.deviceId },
          opts,
        );
        return { status: 200, body: { done: true } };
      }

      case OWNER_ACCESS_PATHS.restore: {
        const parsed = ownerDeviceActionSchema.safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        await rpc.unary(
          OwnerAccessService.method.restoreOwnerDevice,
          { deviceId: parsed.data.deviceId },
          opts,
        );
        return { status: 200, body: { done: true } };
      }

      case OWNER_ACCESS_PATHS.issueTicket: {
        const reply = await rpc.unary(OwnerAccessService.method.issueTicket, {}, opts);
        return {
          status: 200,
          body: {
            ticket: reply.ticket,
            expiresAt: reply.expiresAtMs,
            environmentId: reply.environmentId,
            fingerprint: reply.fingerprint,
            computer: reply.computer,
          },
        };
      }

      case OWNER_ACCESS_PATHS.ticketStatus: {
        const parsed = ownerTicketSchema.safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        const reply = await rpc.unary(
          OwnerAccessService.method.getTicketStatus,
          { ticket: parsed.data.ticket },
          opts,
        );
        return {
          status: 200,
          body: mapTicketState(
            reply.state,
            reply.expiresAtMs,
            reply.deviceName,
            reply.hasDeviceName,
            reply.deviceKind,
            reply.hasDeviceKind,
          ),
        };
      }

      case OWNER_ACCESS_PATHS.cancelTicket: {
        const parsed = ownerTicketSchema.safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        await rpc.unary(
          OwnerAccessService.method.cancelTicket,
          { ticket: parsed.data.ticket },
          opts,
        );
        return { status: 200, body: { done: true } };
      }

      default:
        return undefined;
    }
  } catch (error) {
    return mapProtoAccessError(error);
  } finally {
    rpc.dispose();
  }
}
