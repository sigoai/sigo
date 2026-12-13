import {
  challengeRequestSchema,
  changePolicySchema,
  confirmDeviceSchema,
  decideApprovalSchema,
  DEVICE_ACCESS_PATHS,
  grantRedemptionSchema,
  proofSchema,
  revokeDeviceSchema,
  ticketRedemptionSchema,
} from "@sigo/access/contract";
import { isSessionPurpose, SESSION_LIFETIME_SECONDS } from "@sigo/access/server";

import type { ApiRoute, DeviceContext, DeviceHandler } from "./api-context.ts";
import { readJson, reject, send } from "./http-io.ts";
import type { WorkbenchAccess } from "./workbench.ts";

// Trusted device onboarding and proof-bearing Access endpoints (via Relay tunnel, ADR-0014):
// challenge, grant and ticket redemption, approval status, "require approval for new devices" toggle,
// approve/deny, reconnect, device list, "That's me", revoke, and sign out. Local owner calls to these
// always return 403 `device_only` and should use the proof-free `/api/access/*` endpoints instead.

/** Trusted device with an active session: returns 401 if missing or expired. */
function withSession(
  run: (context: DeviceContext & { session: string }) => Promise<void>,
): DeviceHandler {
  return async (context) => {
    const { session, options, response } = context;
    if (!session || !options.access.hasSession(session))
      return reject(response, 401, "session_required");
    return run({ ...context, session });
  };
}

const challenge: DeviceHandler = async ({ request, response, options, session }) => {
  const parsed = challengeRequestSchema.safeParse(await readJson(request));
  if (!parsed.success) return reject(response, 400, "invalid_request");
  const { purpose } = parsed.data;
  const needsSession = isSessionPurpose(purpose);
  if (needsSession && (!session || !options.access.hasSession(session))) {
    return reject(response, 401, "session_required");
  }
  const issued = await options.access.issueChallenge(
    purpose,
    needsSession ? session : undefined,
    "commitment" in parsed.data ? parsed.data.commitment : undefined,
  );
  if (!issued) return reject(response, 429, "try_again");
  return send(response, 200, { challenge: issued });
};

const grant: DeviceHandler = async ({ request, response, options, session, setSession }) => {
  const redemption = grantRedemptionSchema.safeParse(await readJson(request));
  if (!redemption.success) return reject(response, 400, "invalid_request");
  const result = await options.access.redeemGrant(redemption.data);
  if (result === "service_unavailable") return reject(response, 503, result);
  if (typeof result === "string") return reject(response, 403, result);
  if (session) await options.access.disconnect(session);
  if ("pending" in result) {
    // "Require approval for new devices": hand the token to the device first; approval registers it as an AccessSession.
    setSession(result.pending.session, SESSION_LIFETIME_SECONDS);
    return send(response, 202, { pending: { expiresAt: result.pending.expiresAt } });
  }
  setSession(result.session, SESSION_LIFETIME_SECONDS);
  return send(response, 200, { trusted: true });
};

const ticket: DeviceHandler = async ({ request, response, options, session, setSession }) => {
  const redemption = ticketRedemptionSchema.safeParse(await readJson(request));
  if (!redemption.success) return reject(response, 400, "invalid_request");
  const result = await options.access.redeemTicket(redemption.data);
  if (typeof result === "string") return reject(response, 403, result);
  if (session) await options.access.disconnect(session);
  setSession(result.session, SESSION_LIFETIME_SECONDS);
  return send(response, 200, { trusted: true });
};

const approval: DeviceHandler = async ({ response, options, session }) => {
  if (!session) return reject(response, 401, "session_required");
  return send(response, 200, await options.access.approvalStatus(session));
};

const policy = withSession(async ({ request, response, options, session }) => {
  const change = changePolicySchema.safeParse(await readJson(request));
  if (!change.success) return reject(response, 400, "invalid_request");
  if (!(await options.access.changePolicy(session, change.data, change.data.policy)))
    return reject(response, 403, "invalid_proof");
  return send(response, 200, { policy: change.data.policy });
});

function decide(decision: "approve" | "deny"): DeviceHandler {
  return withSession(async ({ request, response, options, session }) => {
    const parsed = decideApprovalSchema.safeParse(await readJson(request));
    if (!parsed.success) return reject(response, 400, "invalid_request");
    const result = await options.access.decideApproval(
      session,
      parsed.data,
      parsed.data.deviceId,
      decision,
    );
    if (result === "service_unavailable") return reject(response, 503, result);
    if (result === "invalid_proof") return reject(response, 403, result);
    if (result === "unknown_request") return reject(response, 404, result);
    return send(response, 200, decision === "approve" ? { approved: true } : { denied: true });
  });
}

const connect: DeviceHandler = async ({ request, response, options, session, setSession }) => {
  const proof = proofSchema.safeParse(await readJson(request));
  if (!proof.success) return reject(response, 400, "invalid_request");
  const token = await options.access.connect(proof.data);
  if (!token) return reject(response, 401, "untrusted_device");
  if (session) await options.access.disconnect(session);
  setSession(token, SESSION_LIFETIME_SECONDS);
  return send(response, 200, { connected: true });
};

const devices = withSession(async ({ request, response, options, session }) => {
  const proof = proofSchema.safeParse(await readJson(request));
  if (!proof.success) return reject(response, 400, "invalid_request");
  const trusted = await options.access.trustedDevices(session, proof.data);
  if (!trusted) return reject(response, 403, "invalid_proof");
  return send(response, 200, trusted);
});

const confirm = withSession(async ({ request, response, options, session }) => {
  const proof = confirmDeviceSchema.safeParse(await readJson(request));
  if (!proof.success) return reject(response, 400, "invalid_request");
  const result = await options.access.confirmDevice(session, proof.data, proof.data.deviceId);
  if (result === "invalid_proof") return reject(response, 403, result);
  if (result === "unknown_device") return reject(response, 404, result);
  return send(response, 200, { confirmed: true });
});

const revoke = withSession(async ({ request, response, options, session }) => {
  const proof = revokeDeviceSchema.safeParse(await readJson(request));
  if (!proof.success) return reject(response, 400, "invalid_request");
  const result = await options.access.revokeDevice(session, proof.data, proof.data.deviceId);
  if (result === "invalid_proof") return reject(response, 403, result);
  if (result === "current_device") return reject(response, 409, result);
  return send(response, 200, { revoked: true });
});

const logout: DeviceHandler = async ({ response, options, session, setSession }) => {
  if (session) await options.access.disconnect(session);
  setSession("", 0);
  return send(response, 200, { disconnected: true });
};

/** Routes for Trusted device onboarding and Access endpoints. */
export const DEVICE_ROUTES: Readonly<Record<string, ApiRoute>> = {
  [DEVICE_ACCESS_PATHS.challenge]: { device: challenge },
  [DEVICE_ACCESS_PATHS.grant]: { device: grant },
  [DEVICE_ACCESS_PATHS.ticket]: { device: ticket },
  [DEVICE_ACCESS_PATHS.approval]: { device: approval },
  [DEVICE_ACCESS_PATHS.policy]: { device: policy },
  [DEVICE_ACCESS_PATHS.approve]: { device: decide("approve") },
  [DEVICE_ACCESS_PATHS.deny]: { device: decide("deny") },
  [DEVICE_ACCESS_PATHS.connect]: { device: connect },
  [DEVICE_ACCESS_PATHS.devices]: { device: devices },
  [DEVICE_ACCESS_PATHS.confirm]: { device: confirm },
  [DEVICE_ACCESS_PATHS.revoke]: { device: revoke },
  [DEVICE_ACCESS_PATHS.logout]: { device: logout },
};

/** Trusted device workbench access: Access verifies session and proof, Take control displays device name, and streams end on session expiry or core switch. */
export function deviceAccess({
  options,
  session,
}: {
  options: Pick<DeviceContext["options"], "access" | "watchCore">;
  session: string | undefined;
}): WorkbenchAccess {
  const { access } = options;
  return {
    relay: true,
    controlScopeId: session ?? "",
    holder: () => ({
      kind: "device",
      name: session ? (access.sessionDeviceName(session) ?? null) : null,
    }),
    active: () => !!session && access.hasSession(session),
    mayControl: () => !!session && access.mayControlTerminals(session),
    async authorize(purpose, body) {
      const proof = proofSchema.safeParse(body);
      if (!proof.success) return purpose === "observe" ? "invalid_request" : "invalid_proof";
      return session &&
        (await access.authorizeSession(purpose, session, proof.data)) &&
        access.hasSession(session)
        ? undefined
        : "invalid_proof";
    },
    watch(controller) {
      const unwatchSession = session ? access.watchAccessSession(session, controller) : () => {};
      const unwatchCore = options.watchCore(controller);
      return () => {
        unwatchSession();
        unwatchCore();
      };
    },
  };
}
