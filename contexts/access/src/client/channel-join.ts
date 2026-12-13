import { requestChannelSession, type ChannelEnrollment } from "@sigo/relay/channel-client";
import { z } from "zod";

import {
  approvalStatusSchema,
  CHANNEL_ENROLLMENT_INTENT,
  challengeResponseSchema,
  DEVICE_ACCESS_PATHS,
  grantPendingSchema,
  type ApprovalStatus,
  type DeviceLabel,
  type DeviceProof,
} from "../contract.ts";
import { commitGrant, deviceVerificationCode, type Sha256 } from "./grant.ts";
import { AccessRefused, EnvironmentError, type GrantIssuer, type WaitingApproval } from "./join.ts";

const trustedSchema = z.object({ trusted: z.literal(true) });
const errorCode = z.object({ error: z.string() });

export interface ChannelGrantOptions {
  readonly key: DeviceProof["key"];
  readonly pin: string;
  readonly sha256: Sha256;
  readonly issueGrant: GrantIssuer;
  readonly label?: DeviceLabel;
  pending?(review: WaitingApproval, cancel: (signal: AbortSignal) => Promise<void>): void;
  readonly approvalChanged?: (status: ApprovalStatus) => void;
}

/** Starts acquiring a grant immediately; authenticating the Host reply gates the only redemption attempt. */
export async function beginChannelGrant(
  options: ChannelGrantOptions,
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
      const reply = await requestChannelSession(
        session,
        DEVICE_ACCESS_PATHS.grant,
        {
          grant: await grant,
          nonce,
          device: options.label,
        },
        active,
      );
      if (reply.status === 403) throw new AccessRefused("grant_rejected");
      if (reply.status === 200) {
        trustedSchema.parse(reply.body);
        return {};
      }
      if (reply.status !== 202)
        throw new EnvironmentError(reply.status, errorCode.safeParse(reply.body).data?.error);
      const {
        pending: { expiresAt },
      } = grantPendingSchema.parse(reply.body);
      const code = await deviceVerificationCode(
        options.pin,
        { ...proof, key: options.key },
        nonce,
        options.sha256,
      );
      options.pending?.({ code, expiresAt }, async (cancelSignal) => {
        const canceled = await requestChannelSession(
          session,
          DEVICE_ACCESS_PATHS.logout,
          {},
          AbortSignal.any([active, cancelSignal]),
        );
        if (canceled.status !== 200) throw new EnvironmentError(canceled.status);
      });
      return { approval: awaitApproval(session, expiresAt, active, options.approvalChanged) };
    },
  };
}

async function awaitApproval(
  session: Parameters<typeof requestChannelSession>[0],
  expiresAt: number,
  signal: AbortSignal,
  onStatus: ChannelGrantOptions["approvalChanged"],
) {
  while (Date.now() < expiresAt) {
    const reply = await requestChannelSession(session, DEVICE_ACCESS_PATHS.approval, {}, signal);
    if (reply.status !== 200) throw new EnvironmentError(reply.status);
    const approval = approvalStatusSchema.parse(reply.body);
    onStatus?.(approval);
    if (approval.state === "approved") return;
    if (approval.state !== "pending") throw new AccessRefused("grant_rejected");
    await new Promise<void>((resolve) => {
      const stop = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
        resolve();
      };
      const timer = setTimeout(stop, 1_000);
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
    });
    signal.throwIfAborted();
  }
  onStatus?.({ state: "expired" });
  throw new AccessRefused("grant_rejected");
}
