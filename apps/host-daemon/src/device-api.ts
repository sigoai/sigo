import {
  channelGrantSchema,
  channelTicketSchema,
  changePolicySchema,
  confirmDeviceSchema,
  decideApprovalSchema,
  DEVICE_ACCESS_PATHS,
  revokeDeviceSchema,
} from "@sigo/access/contract";
import { z } from "zod";

import type { ApiRoute, ChannelCaller, DeviceContext, DeviceHandler } from "./api-context.ts";
import { ChannelRequest } from "./channel-io.ts";
import { readJson, reject, send } from "./http-io.ts";
import type { WorkbenchAccess } from "./workbench.ts";

function authorized(run: DeviceHandler): DeviceHandler {
  return (context) =>
    context.channel.active()
      ? run(context)
      : Promise.resolve(reject(context.response, 401, "session_required"));
}

const grant: DeviceHandler = async ({ request, response, channel }) => {
  if (!(request instanceof ChannelRequest)) return reject(response, 403, "device_only");
  const redemption = channelGrantSchema.safeParse(await readJson(request));
  if (!redemption.success) return reject(response, 400, "invalid_request");
  const result = await channel.redeemGrant(redemption.data, request.signal);
  if (result === "service_unavailable") return reject(response, 503, result);
  if (typeof result === "string") return reject(response, 403, result);
  return send(response, "pending" in result ? 202 : 200, result);
};

const ticket: DeviceHandler = async ({ request, response, channel }) => {
  if (!(request instanceof ChannelRequest)) return reject(response, 403, "device_only");
  const redemption = channelTicketSchema.safeParse(await readJson(request));
  if (!redemption.success) return reject(response, 400, "invalid_request");
  const result = await channel.redeemTicket(redemption.data, request.signal);
  return result === "trusted"
    ? send(response, 200, { trusted: true })
    : reject(response, 403, result);
};

const emptyBody = z.strictObject({});

const approval: DeviceHandler = async ({ request, response, channel }) => {
  if (!emptyBody.safeParse(await readJson(request)).success)
    return reject(response, 400, "invalid_request");
  return send(response, 200, await channel.approvalStatus());
};

const policy = authorized(async ({ request, response, options, channel }) => {
  const parsed = changePolicySchema.pick({ policy: true }).safeParse(await readJson(request));
  if (!parsed.success) return reject(response, 400, "invalid_request");
  const { policy } = parsed.data;
  if (!channel.active() || !(await options.access.changeChannelPolicy(channel.deviceId, policy)))
    return reject(response, 403, "invalid_proof");
  return send(response, 200, { policy });
});

function decide(decision: "approve" | "deny"): DeviceHandler {
  return authorized(async ({ request, response, options, channel }) => {
    if (!(request instanceof ChannelRequest)) return reject(response, 403, "device_only");
    const parsed = decideApprovalSchema
      .pick({ deviceId: true })
      .strict()
      .safeParse(await readJson(request));
    if (!parsed.success) return reject(response, 400, "invalid_request");
    if (!channel.active()) return reject(response, 401, "session_required");
    const result = await options.access.decideChannelApproval(
      channel.deviceId,
      parsed.data.deviceId,
      decision,
      request.signal,
    );
    if (result === "service_unavailable") return reject(response, 503, result);
    if (result === "invalid_proof") return reject(response, 403, result);
    if (result === "unknown_request") return reject(response, 404, result);
    return send(response, 200, decision === "approve" ? { approved: true } : { denied: true });
  });
}

const devices = authorized(async ({ response, options, channel }) => {
  const trusted = await options.access.channelTrustedDevices(channel.deviceId);
  return trusted ? send(response, 200, trusted) : reject(response, 403, "invalid_proof");
});

const confirm = authorized(async ({ request, response, options, channel }) => {
  const target = confirmDeviceSchema.pick({ deviceId: true }).safeParse(await readJson(request));
  if (!target.success) return reject(response, 400, "invalid_request");
  if (!channel.active()) return reject(response, 401, "session_required");
  const result = await options.access.confirmChannelDevice(channel.deviceId, target.data.deviceId);
  if (result === "invalid_proof") return reject(response, 403, result);
  if (result === "unknown_device") return reject(response, 404, result);
  return send(response, 200, { confirmed: true });
});

const revoke = authorized(async ({ request, response, options, channel }) => {
  const target = revokeDeviceSchema.pick({ deviceId: true }).safeParse(await readJson(request));
  if (!target.success) return reject(response, 400, "invalid_request");
  if (!channel.active()) return reject(response, 401, "session_required");
  const result = await options.access.revokeChannelDevice(channel.deviceId, target.data.deviceId);
  if (result === "invalid_proof") return reject(response, 403, result);
  if (result === "current_device") return reject(response, 409, result);
  return send(response, 200, { revoked: true });
});

const logout: DeviceHandler = async ({ request, response, channel }) => {
  if (!channel.active()) {
    if (!emptyBody.safeParse(await readJson(request)).success)
      return reject(response, 400, "invalid_request");
    if (!(await channel.cancelPendingApproval())) return reject(response, 401, "session_required");
  } else channel.disconnect();
  return send(response, 200, { disconnected: true });
};

/** Routes for Trusted device onboarding and Access endpoints. */
export const DEVICE_ROUTES: Readonly<Record<string, ApiRoute>> = {
  [DEVICE_ACCESS_PATHS.grant]: { device: grant },
  [DEVICE_ACCESS_PATHS.ticket]: { device: ticket },
  [DEVICE_ACCESS_PATHS.approval]: { device: approval },
  [DEVICE_ACCESS_PATHS.policy]: { device: policy },
  [DEVICE_ACCESS_PATHS.approve]: { device: decide("approve") },
  [DEVICE_ACCESS_PATHS.deny]: { device: decide("deny") },
  [DEVICE_ACCESS_PATHS.devices]: { device: devices },
  [DEVICE_ACCESS_PATHS.confirm]: { device: confirm },
  [DEVICE_ACCESS_PATHS.revoke]: { device: revoke },
  [DEVICE_ACCESS_PATHS.logout]: { device: logout },
};

/** The verified device controls its channel until Access or the stream ends. */
export function channelAccess(
  caller: ChannelCaller,
  options: Pick<DeviceContext["options"], "watchCore">,
): WorkbenchAccess {
  const terminalReplayScope = caller.terminalReplayScope();
  return {
    relay: true,
    controlScopeId: caller.scope,
    ...(terminalReplayScope && { terminalReplayScope }),
    holder: () => ({ kind: "device", name: caller.deviceName() ?? null }),
    active: () => caller.active(),
    mayControl: () => caller.active(),
    authorize: () => (caller.active() ? undefined : "invalid_proof"),
    watch(controller) {
      const abort = () => controller.abort(caller.lifetime.reason);
      if (caller.lifetime.aborted) abort();
      else caller.lifetime.addEventListener("abort", abort, { once: true });
      const unwatchCore = options.watchCore(controller);
      return () => {
        caller.lifetime.removeEventListener("abort", abort);
        unwatchCore();
      };
    },
  };
}
