import {
  AccessRefused,
  AddDeviceRefused,
  addDeviceVerificationCode,
  commitGrant,
  deviceVerificationCode,
  type GrantIssuer,
  type Sha256,
  type WaitingApproval,
} from "@sigo/access/client";
import {
  CHANNEL_ENROLLMENT_INTENT,
  challengeResponseSchema,
  type AddDeviceCodeRedemption,
  type ApprovalStatus,
  type DeviceKey,
  type DeviceLabel,
} from "@sigo/access/contract";
import {
  AddDeviceCodeState,
  createDaemonRpcClient,
  DeviceAccessService,
  DOMAIN_CODES,
  isDaemonRpcError,
  RedeemGrantOutcome,
  StatusCode,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";
import type { ChannelEnrollment } from "@sigo/relay/channel-client";
import type { Session } from "@sigo/secure-channel";

import { ACCESS_DEADLINE_MS, getApprovalStatus, logOutDevice } from "./device-access.ts";
import { EnvironmentUpdateRequired } from "./protocol-session.ts";

// How a device joins a computer on a Secure channel that does not trust it yet: with an
// Account-signed BootstrapGrant, or with the AddDeviceTicket from an "Add phone" QR code.

const APPROVAL_POLL_MS = 1_000;

export interface GrantEnrollmentOptions {
  readonly key: DeviceKey;
  readonly pin: string;
  readonly sha256: Sha256;
  readonly issueGrant: GrantIssuer;
  readonly label?: DeviceLabel;
  pending?(review: WaitingApproval, cancel: (signal: AbortSignal) => Promise<void>): void;
  readonly approvalChanged?: (status: ApprovalStatus) => void;
}

export type EnrollmentApproval = Pick<GrantEnrollmentOptions, "pending" | "approvalChanged">;

function observeApproval(
  session: Session,
  review: WaitingApproval,
  signal: AbortSignal,
  options: EnrollmentApproval,
  refusal: (state: "denied" | "expired" | "revoked") => Error,
): { approval: Promise<void> } {
  options.pending?.(review, (cancelSignal) =>
    withRpc(session, (rpc) => logOutDevice(rpc, AbortSignal.any([signal, cancelSignal]))),
  );
  return {
    approval: withRpc(session, (rpc) =>
      awaitApproval(rpc, signal, options.approvalChanged, refusal),
    ),
  };
}

/** Run Access calls on a session that the caller keeps open. */
async function withRpc<T>(session: Session, run: (rpc: DaemonRpcClient) => Promise<T>): Promise<T> {
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    return await run(rpc);
  } finally {
    rpc.dispose();
  }
}

function isDenied(error: unknown): boolean {
  return isDaemonRpcError(error) && error.status === StatusCode.PERMISSION_DENIED;
}

/**
 * Starts acquiring a BootstrapGrant immediately; authenticating the Host reply gates the only
 * redemption attempt.
 */
export async function beginGrantEnrollment(
  options: GrantEnrollmentOptions,
  signal: AbortSignal,
): Promise<ChannelEnrollment> {
  signal.throwIfAborted();
  const grant = options.issueGrant(options.key, signal);
  void grant.catch(() => {});
  const { nonce, commitment } = await commitGrant(options.key, options.sha256);

  return {
    intent: {
      operation: CHANNEL_ENROLLMENT_INTENT,
      payload: new TextEncoder().encode(JSON.stringify({ commitment })),
    },
    async complete(session, challenge, active) {
      const proof = challengeResponseSchema.parse({ challenge });
      const request = {
        grant: await grant,
        nonce,
        ...(options.label && { device: options.label }),
      };
      const reply = await withRpc(session, (rpc) =>
        rpc.unary(DeviceAccessService.method.redeemGrant, request, {
          deadlineMs: ACCESS_DEADLINE_MS,
          signal: active,
        }),
      ).catch((error: unknown) => {
        throw isDenied(error) ? new AccessRefused("grant_rejected") : error;
      });
      if (reply.outcome !== RedeemGrantOutcome.PENDING) return {};

      const expiresAt = reply.pendingExpiresAtMs;
      const code = await deviceVerificationCode(
        options.pin,
        { ...proof, key: options.key },
        nonce,
        options.sha256,
      );
      return observeApproval(
        session,
        { code, expiresAt },
        active,
        options,
        () => new AccessRefused("grant_rejected"),
      );
    },
  };
}

async function awaitApproval(
  rpc: DaemonRpcClient,
  signal: AbortSignal,
  onStatus: GrantEnrollmentOptions["approvalChanged"],
  refusal: (state: "denied" | "expired" | "revoked") => Error,
): Promise<void> {
  for (;;) {
    const approval = await getApprovalStatus(rpc, signal);
    onStatus?.(approval);
    if (approval.state === "approved") return;
    if (approval.state !== "pending") throw refusal(approval.state);
    await new Promise<void>((resolve) => {
      const stop = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
        resolve();
      };
      const timer = setTimeout(stop, APPROVAL_POLL_MS);
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
    });
    signal.throwIfAborted();
  }
}

/** What this device uses to derive its own Verification code. */
export type EnrollmentIdentity = Pick<GrantEnrollmentOptions, "key" | "pin" | "sha256">;

/** Redeem only after the authenticated Host advertises policy-aware enrollment. */
export async function redeemAddDeviceCode(
  session: Session,
  { code, device }: AddDeviceCodeRedemption,
  signal: AbortSignal,
  options: EnrollmentIdentity & EnrollmentApproval & { readonly cancelPending?: boolean },
): Promise<{ approval?: Promise<void> }> {
  const callOptions = { deadlineMs: ACCESS_DEADLINE_MS, signal };
  const reply = await withRpc(session, async (rpc) => {
    const capability = await rpc.unary(
      DeviceAccessService.method.getApprovalStatus,
      {},
      callOptions,
    );
    if (!capability.supportsAddDeviceApproval) throw new EnvironmentUpdateRequired("update_daemon");
    return rpc.unary(
      DeviceAccessService.method.redeemAddDeviceCode,
      { code, ...(device && { device }), supportsApproval: true },
      callOptions,
    );
  }).catch((error: unknown) => {
    if (!isDenied(error)) throw error;
    const revoked = isDaemonRpcError(error) && error.domainCode === DOMAIN_CODES.DEVICE_REVOKED;
    throw new AddDeviceRefused(revoked ? "device_revoked" : "invalid_ticket");
  });

  if (reply.trusted) return {};
  switch (reply.terminalState) {
    case AddDeviceCodeState.DENIED:
      throw new AddDeviceRefused("approval_denied");
    case AddDeviceCodeState.CANCELLED:
      throw new AddDeviceRefused("approval_cancelled");
    case AddDeviceCodeState.EXPIRED:
      throw new AddDeviceRefused("approval_expired");
    case AddDeviceCodeState.REVOKED:
      throw new AddDeviceRefused("device_revoked");
  }
  const approval = reply.approval;
  if (!approval || approval.expiresAtMs <= 0) throw new AddDeviceRefused("invalid_ticket");

  if (options.cancelPending) {
    await withRpc(session, (rpc) => logOutDevice(rpc, signal));
    return {};
  }

  const verificationCode = await addDeviceVerificationCode(options, code);
  if (approval.code !== verificationCode) {
    // Nobody can match these codes, so do not leave a request behind on the computer.
    await withRpc(session, (rpc) => logOutDevice(rpc, signal)).catch(() => undefined);
    throw new AddDeviceRefused("code_mismatch");
  }

  return observeApproval(
    session,
    { code: verificationCode, expiresAt: approval.expiresAtMs },
    signal,
    options,
    (state) =>
      new AddDeviceRefused(
        state === "revoked"
          ? "device_revoked"
          : state === "denied"
            ? "approval_denied"
            : "approval_expired",
      ),
  );
}
