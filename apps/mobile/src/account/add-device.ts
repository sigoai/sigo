import { sha256 } from "@noble/hashes/sha2.js";
import { addDeviceWithCode, type AddDevicePort } from "@sigo/access/client";
import type { AddDeviceCode } from "@sigo/access/contract";

import { readJson } from "../environment/connection.ts";
import { loadOrCreateDevice } from "../environment/device-key.ts";
import { mobileDeviceLabel } from "../environment/device-label.ts";
import { pinnedRelayConnection } from "../environment/relay.ts";
import {
  authorizeMobileEnvironment,
  authorizeMobileService,
  clearMobileService,
} from "../security/access-scopes.ts";
import { accountApi, AccountSessionExpired } from "./account-api.ts";
import { readBearer, signInWithAddDeviceLogin } from "./account-client.ts";

// Scanning the "Add phone" QR code: connects phone-side platform capabilities to the shared flow (@sigo/access/client).
// The login handoff saves the session via expoClient; the Environment public key is checked against the QR fingerprint first,
// and only after matching is it used to establish the Relay connection and redeem the ticket.
// Uses the same device key as normal computer access (scope `relay:<service>|<environment>`), then connects with it directly.

/** Signs in via the QR code and trusts this device; afterwards the computer connection uses the key-pinned connection. Throws AddDeviceRefused if refused. */
export async function addThisPhone(code: AddDeviceCode, signal: AbortSignal): Promise<void> {
  const service = new URL(code.service);
  const scope = `relay:${service.origin}|${code.environmentId}`;
  const signer = await loadOrCreateDevice(scope);
  let connection: ReturnType<typeof pinnedRelayConnection> | undefined;
  const port: AddDevicePort = {
    async signIn(login) {
      const previous = await readBearer(service);
      const ok = await signInWithAddDeviceLogin(service, login);
      if (ok) {
        if (previous && previous !== (await readBearer(service)))
          await clearMobileService(service.origin);
        await authorizeMobileService(service.origin);
      }
      return ok;
    },
    async environmentKey(keySignal) {
      try {
        const { environments } = await accountApi(service).readEnvironments(keySignal);
        return environments.find(({ id }) => id === code.environmentId)?.publicKey;
      } catch (error) {
        // Just-redeemed session is gone: treat as computer not in Account.
        if (error instanceof AccountSessionExpired) return undefined;
        throw error;
      }
    },
    sha256: (bytes) => sha256(bytes),
    async post(pin, path, body, postSignal) {
      connection ??= pinnedRelayConnection(service, code.environmentId, pin);
      const reply = await connection.post(path, body, postSignal);
      return { status: reply.status, body: await readJson(reply) };
    },
    device: { key: signer.key, sign: (message) => signer.sign(message) },
    label: mobileDeviceLabel(),
  };
  await addDeviceWithCode(code, port, signal);
  signal.throwIfAborted();
  await authorizeMobileEnvironment({ origin: service.origin, environmentId: code.environmentId });
}
