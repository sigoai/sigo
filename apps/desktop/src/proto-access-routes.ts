import {
  DEVICE_ACCESS_PATHS,
  OWNER_ACCESS_PATHS,
  ownerDeviceActionSchema,
  ownerPolicySchema,
  ownerTicketSchema,
  type OwnerDevices,
} from "@sigo/access/contract";
import {
  DeviceAccessService,
  isDaemonRpcError,
  OwnerAccessService,
  StatusCode,
} from "@sigo/daemon-protocol";
import {
  mapPendingApproval,
  mapProtoAccessError,
  mapTicketState,
  mapTrustedDevice,
} from "@sigo/environment/proto-relay";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";

import type { DesktopUnixDaemonConnection } from "./unix-daemon-connection.ts";

const MAX_LOCAL_API_BODY_BYTES = 4096;

const OWNER_ACCESS_PATH_SET = new Set<string>(Object.values(OWNER_ACCESS_PATHS));
const DEVICE_ACCESS_PATH_SET = new Set<string>(Object.values(DEVICE_ACCESS_PATHS));

export interface ProtoAccessRouteRequest {
  readonly path: string;
  readonly body?: Uint8Array;
  readonly signal: AbortSignal;
}

function parseJsonBody(body: Uint8Array | undefined): { ok: true; value: unknown } | { ok: false } {
  if (!body || body.byteLength === 0) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(new TextDecoder().decode(body)) as unknown };
  } catch {
    return { ok: false };
  }
}

/**
 * Dispatches Local-owner Access management routes (`/api/access/*`) and device-only refusal checks
 * (`/api/devices`, `/api/policy`, etc.) directly onto `OwnerAccessService` / `DeviceAccessService`
 * over Desktop's shared Unix socket mux (SIGO-854).
 */
export async function dispatchProtoAccessRoute(
  unix: DesktopUnixDaemonConnection,
  request: ProtoAccessRouteRequest,
): Promise<Response | undefined> {
  const pathname = request.path.split("?", 1)[0] ?? request.path;
  const isOwnerPath = OWNER_ACCESS_PATH_SET.has(pathname);
  const isDevicePath = DEVICE_ACCESS_PATH_SET.has(pathname);
  if (!isOwnerPath && !isDevicePath) return undefined;

  if (request.body && request.body.byteLength > MAX_LOCAL_API_BODY_BYTES) {
    return Response.json({ error: "payload_too_large" }, { status: 413 });
  }

  const json = parseJsonBody(request.body);
  if (!json.ok) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }

  try {
    if (isDevicePath) {
      // Desktop calls on Unix socket always execute as LocalOwner; dispatch to DeviceAccessService
      // so the daemon enforces `PERMISSION_DENIED` (`device_only`) uniformly across transports.
      if (pathname === DEVICE_ACCESS_PATHS.policy) {
        await unix.unary(DeviceAccessService.method.setPolicy, { policy: "" }, request.signal);
      } else if (pathname === DEVICE_ACCESS_PATHS.ticket) {
        await unix.unary(DeviceAccessService.method.redeemTicket, { ticket: "" }, request.signal);
      } else {
        await unix.unary(DeviceAccessService.method.listDevices, {}, request.signal);
      }
      return Response.json({ error: "device_only" }, { status: 403 });
    }

    switch (pathname) {
      case OWNER_ACCESS_PATHS.devices: {
        const reply = await unix.unary(
          OwnerAccessService.method.listOwnerDevices,
          {},
          request.signal,
        );
        const result: OwnerDevices = {
          policy: reply.policy === "approve" ? "approve" : "trust",
          approvals: reply.approvals.map(mapPendingApproval),
          devices: reply.devices.map(mapTrustedDevice),
          revoked: reply.revoked.map((r) => ({ id: r.id, revokedAt: r.revokedAtMs })),
        };
        return Response.json(result, { status: 200 });
      }

      case OWNER_ACCESS_PATHS.policy: {
        const parsed = ownerPolicySchema.safeParse(json.value);
        if (!parsed.success) return Response.json({ error: "invalid_request" }, { status: 400 });
        const reply = await unix.unary(
          OwnerAccessService.method.setOwnerPolicy,
          { policy: parsed.data.policy },
          request.signal,
        );
        return Response.json({ policy: reply.policy }, { status: 200 });
      }

      case OWNER_ACCESS_PATHS.confirm: {
        const parsed = ownerDeviceActionSchema.safeParse(json.value);
        if (!parsed.success) return Response.json({ error: "invalid_request" }, { status: 400 });
        await unix.unary(
          OwnerAccessService.method.confirmOwnerDevice,
          { deviceId: parsed.data.deviceId },
          request.signal,
        );
        return Response.json({ done: true }, { status: 200 });
      }

      case OWNER_ACCESS_PATHS.revoke: {
        const parsed = ownerDeviceActionSchema.safeParse(json.value);
        if (!parsed.success) return Response.json({ error: "invalid_request" }, { status: 400 });
        await unix.unary(
          OwnerAccessService.method.revokeOwnerDevice,
          { deviceId: parsed.data.deviceId },
          request.signal,
        );
        return Response.json({ done: true }, { status: 200 });
      }

      case OWNER_ACCESS_PATHS.restore: {
        const parsed = ownerDeviceActionSchema.safeParse(json.value);
        if (!parsed.success) return Response.json({ error: "invalid_request" }, { status: 400 });
        await unix.unary(
          OwnerAccessService.method.restoreOwnerDevice,
          { deviceId: parsed.data.deviceId },
          request.signal,
        );
        return Response.json({ done: true }, { status: 200 });
      }

      case OWNER_ACCESS_PATHS.approve: {
        const parsed = ownerDeviceActionSchema.safeParse(json.value);
        if (!parsed.success) return Response.json({ error: "invalid_request" }, { status: 400 });
        await unix.unary(
          OwnerAccessService.method.approveOwnerDevice,
          { deviceId: parsed.data.deviceId },
          request.signal,
        );
        return Response.json({ done: true }, { status: 200 });
      }

      case OWNER_ACCESS_PATHS.deny: {
        const parsed = ownerDeviceActionSchema.safeParse(json.value);
        if (!parsed.success) return Response.json({ error: "invalid_request" }, { status: 400 });
        await unix.unary(
          OwnerAccessService.method.denyOwnerDevice,
          { deviceId: parsed.data.deviceId },
          request.signal,
        );
        return Response.json({ done: true }, { status: 200 });
      }

      case OWNER_ACCESS_PATHS.issueTicket: {
        const reply = await unix.unary(OwnerAccessService.method.issueTicket, {}, request.signal);
        return Response.json(
          {
            ticket: reply.ticket,
            expiresAt: reply.expiresAtMs,
            environmentId: reply.environmentId,
            fingerprint: reply.fingerprint,
            computer: reply.computer,
          },
          { status: 200 },
        );
      }

      case OWNER_ACCESS_PATHS.ticketStatus: {
        const parsed = ownerTicketSchema.safeParse(json.value);
        if (!parsed.success) return Response.json({ error: "invalid_request" }, { status: 400 });
        const reply = await unix.unary(
          OwnerAccessService.method.getTicketStatus,
          { ticket: parsed.data.ticket },
          request.signal,
        );
        return Response.json(
          mapTicketState(
            reply.state,
            reply.expiresAtMs,
            reply.deviceName,
            reply.hasDeviceName,
            reply.deviceKind,
            reply.hasDeviceKind,
          ),
          { status: 200 },
        );
      }

      case OWNER_ACCESS_PATHS.cancelTicket: {
        const parsed = ownerTicketSchema.safeParse(json.value);
        if (!parsed.success) return Response.json({ error: "invalid_request" }, { status: 400 });
        await unix.unary(
          OwnerAccessService.method.cancelTicket,
          { ticket: parsed.data.ticket },
          request.signal,
        );
        return Response.json({ done: true }, { status: 200 });
      }

      default:
        return undefined;
    }
  } catch (error: unknown) {
    if (request.signal.aborted || error instanceof EnvironmentUpdateRequired) throw error;
    if (isDaemonRpcError(error) && error.status === StatusCode.UNIMPLEMENTED) return undefined;
    if (isDaemonRpcError(error)) {
      const reply = mapProtoAccessError(error);
      return Response.json(reply.body ?? {}, { status: reply.status });
    }
    throw error;
  }
}
