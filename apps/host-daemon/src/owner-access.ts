import {
  OWNER_ACCESS_PATHS,
  ownerDeviceActionSchema,
  ownerPolicySchema,
  ownerTicketSchema,
  type IssuedTicket,
  type OwnerDevices,
} from "@sigo/access/contract";
import type { Access } from "@sigo/access/server";

// Local owner Access management (ADR-0014): device list, "That's me", revoke, restore, approve and deny,
// "require approval for new devices" toggle, and "Add phone" AddDeviceTicket. Local owner is authenticated
// by the transport and needs no device proof; semantics match `sigo devices` (deletes session and push
// registration in one transaction), and revocation also immediately aborts open connections for that device in this process.

export interface OwnerAccessOptions {
  access: Access;
  /** Issue an AddDeviceTicket along with the environment identity and computer name needed for the QR code. */
  issueTicket(): Promise<IssuedTicket>;
}

/** Handler result: HTTP status code and JSON response body. */
export interface OwnerAccessReply {
  status: number;
  body: object;
}

const ok = (body: object): OwnerAccessReply => ({ status: 200, body });
const fail = (status: number, error: string): OwnerAccessReply => ({ status, body: { error } });
const invalid = fail(400, "invalid_request");

function devicesOf(access: Access): OwnerDevices {
  return {
    policy: access.policy(),
    approvals: access.pendingApprovals(),
    devices: access.listDevices(),
    revoked: access.revokedDevices(),
  };
}

/** Action on a device or request: false means the device or request no longer exists (or the request expired). */
const DEVICE_ACTIONS: Record<
  string,
  { run(access: Access, deviceId: string): boolean; missing: string }
> = {
  [OWNER_ACCESS_PATHS.confirm]: {
    run: (access, id) => access.confirmLocalDevice(id),
    missing: "unknown_device",
  },
  [OWNER_ACCESS_PATHS.revoke]: {
    // Only revoke devices in the list: Access records unknown IDs in the revocation table (pre-banning), which the Local owner endpoint does not do.
    run: (access, id) =>
      access.listDevices().some((device) => device.id === id) && access.revokeLocalDevice(id),
    missing: "unknown_device",
  },
  [OWNER_ACCESS_PATHS.restore]: {
    run: (access, id) => access.restoreLocalDevice(id),
    missing: "unknown_device",
  },
  [OWNER_ACCESS_PATHS.approve]: {
    run: (access, id) => access.approveLocal(id),
    missing: "unknown_request",
  },
  [OWNER_ACCESS_PATHS.deny]: {
    run: (access, id) => access.denyLocal(id),
    missing: "unknown_request",
  },
};

/**
 * Local owner `/api/access/*` endpoints; returns undefined for paths outside this group.
 * The request body is already parsed as `unknown` and narrowed here by schema.
 */
export async function handleOwnerAccess(
  path: string,
  body: unknown,
  options: OwnerAccessOptions,
): Promise<OwnerAccessReply | undefined> {
  const { access } = options;
  if (path === OWNER_ACCESS_PATHS.devices) return ok(devicesOf(access));
  const action = DEVICE_ACTIONS[path];
  if (action) {
    const parsed = ownerDeviceActionSchema.safeParse(body);
    if (!parsed.success) return invalid;
    return action.run(access, parsed.data.deviceId)
      ? ok({ done: true })
      : fail(404, action.missing);
  }
  switch (path) {
    case OWNER_ACCESS_PATHS.policy: {
      const parsed = ownerPolicySchema.safeParse(body);
      if (!parsed.success) return invalid;
      access.setLocalPolicy(parsed.data.policy);
      return ok({ policy: parsed.data.policy });
    }
    case OWNER_ACCESS_PATHS.issueTicket:
      return ok(await options.issueTicket());
    case OWNER_ACCESS_PATHS.ticketStatus: {
      const parsed = ownerTicketSchema.safeParse(body);
      if (!parsed.success) return invalid;
      return ok(access.ticketStatus(parsed.data.ticket));
    }
    case OWNER_ACCESS_PATHS.cancelTicket: {
      const parsed = ownerTicketSchema.safeParse(body);
      if (!parsed.success) return invalid;
      access.cancelTicket(parsed.data.ticket);
      return ok({ done: true });
    }
    default:
      return undefined;
  }
}
