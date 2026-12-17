import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { isDaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { listTrustedDevices } from "@sigo/environment/client";
import { ChannelPendingTrust } from "@sigo/relay/channel-client";
import { z } from "zod";

import { loadDevice } from "../environment/device-key.ts";
import { AccessRefused, ApprovalPending } from "../environment/join.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { mobileAccess } from "../security/access-scopes.ts";
import {
  deleteMobileOfflineSnapshot,
  readMobileOfflineSnapshot,
  writeMobileOfflineSnapshot,
} from "../storage/offline-snapshot-db.ts";
import { mobileExplainerBearer, type MobileExplainerAccess } from "./explainer-request.ts";

const trustTopic = "explainer-device-trust";
const trustLifetimeMs = 7 * 24 * 60 * 60 * 1000;
const p256SpkiPrefix = hexToBytes("3059301306072a8648ce3d020106082a8648ce3d030107034200");
const trustRecord = z.object({
  fingerprint: z.string(),
  checkedAt: z.number(),
  generation: z.string(),
});

export interface FollowUpComputer {
  id: string;
  label: string;
  online: boolean;
  generation: string | null;
  linkedAt: Date;
}

export class ExplainerDeviceUntrusted extends Error {}
export class ExplainerComputerUnavailable extends Error {}

export async function trustedExplainerDevice(
  access: MobileExplainerAccess,
  computer: FollowUpComputer,
  signal: AbortSignal,
) {
  const { service, accountId } = access;
  const { id: environmentId, label, online } = computer;
  const scope = { origin: service.origin, accountId, environmentId };
  const lease = mobileAccess.lease(scope);
  const active = AbortSignal.any([signal, lease.signal, AbortSignal.timeout(6_000)]);
  const guidance = `This phone is not trusted by ${label}. Connect to the computer and approve this phone before sending.`;
  await mobileExplainerBearer(access);
  const device = await loadDevice(`relay:${scope.origin}|${environmentId}`);
  if (lease.signal.aborted || !device) throw new ExplainerDeviceUntrusted(guidance);
  active.throwIfAborted();
  const fingerprint = bytesToHex(sha256(new Uint8Array([...p256SpkiPrefix, ...device.publicKey])));
  const generation = computer.generation ?? computer.linkedAt.toISOString();

  if (!online) {
    const cached = await readMobileOfflineSnapshot(scope, trustTopic)
      .then((stored) => trustRecord.safeParse(stored ? JSON.parse(stored) : undefined))
      .catch(() => undefined);
    active.throwIfAborted();
    const age = cached?.success ? Date.now() - cached.data.checkedAt : undefined;
    if (
      cached?.success &&
      cached.data.fingerprint === fingerprint &&
      cached.data.generation === generation &&
      age !== undefined &&
      age >= 0 &&
      age < trustLifetimeMs
    )
      return device;
    throw new ExplainerDeviceUntrusted(
      `This phone's trust could not be checked while ${label} is offline. Choose another computer or try again when it is back.`,
    );
  }
  try {
    const connection = relayConnectionFor(service, environmentId);
    const trusted = await listTrustedDevices(connection.rpc, active);
    await mobileExplainerBearer(access);
    active.throwIfAborted();
    if (
      trusted.currentDeviceId !== fingerprint ||
      !trusted.devices.some(({ id }) => id === fingerprint)
    )
      throw new ExplainerDeviceUntrusted(guidance);
    await writeMobileOfflineSnapshot(
      scope,
      trustTopic,
      JSON.stringify({ fingerprint, generation, checkedAt: Date.now() }),
    ).catch(() => undefined);
    active.throwIfAborted();
    return device;
  } catch (error) {
    if (
      error instanceof AccessRefused ||
      error instanceof ChannelPendingTrust ||
      (isDaemonRpcError(error) &&
        (error.status === StatusCode.UNAUTHENTICATED ||
          error.status === StatusCode.PERMISSION_DENIED)) ||
      error instanceof ApprovalPending ||
      error instanceof ExplainerDeviceUntrusted ||
      lease.signal.aborted
    ) {
      await deleteMobileOfflineSnapshot(scope, trustTopic).catch(() => undefined);
      throw new ExplainerDeviceUntrusted(guidance);
    }
    signal.throwIfAborted();
    throw new ExplainerComputerUnavailable(
      `Could not check this phone's access to ${label}. Try again or choose another computer.`,
    );
  }
}
