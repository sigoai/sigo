import { sha256 } from "@noble/hashes/sha2.js";
import { AddDeviceRefused } from "@sigo/access/client";
import { environmentKeyFingerprint, type AddDeviceCode } from "@sigo/access/contract";

import { mobileDeviceLabel } from "../environment/device-label.ts";
import { type PhoneConnectionComplete, redeemAddDeviceCode } from "../environment/relay.ts";
import { authorizeMobileService, clearMobileService } from "../security/access-scopes.ts";
import { accountApi, AccountSessionExpired } from "./account-api.ts";
import { readBearer, signInWithAddDeviceLogin } from "./account-client.ts";

/** Sign in via Add phone, then redeem the ticket on the Computer authenticated by the QR fingerprint. */
export async function addThisPhone(
  code: AddDeviceCode,
  signal: AbortSignal,
): Promise<PhoneConnectionComplete> {
  const service = new URL(code.service);
  const previous = await readBearer(service);
  signal.throwIfAborted();
  if (!(await signInWithAddDeviceLogin(service, code.login)))
    throw new AddDeviceRefused("login_rejected");
  if (previous && previous !== (await readBearer(service)))
    await clearMobileService(service.origin);
  await authorizeMobileService(service.origin);
  signal.throwIfAborted();

  const pin = await accountApi(service)
    .readEnvironments(signal)
    .then(
      ({ environments }) => environments.find(({ id }) => id === code.environmentId)?.publicKey,
      (error: unknown) => {
        if (error instanceof AccountSessionExpired) return undefined;
        throw error;
      },
    );
  if (!pin) throw new AddDeviceRefused("not_in_account");
  if ((await environmentKeyFingerprint(pin, sha256)) !== code.fingerprint)
    throw new AddDeviceRefused("key_mismatch");
  signal.throwIfAborted();
  return redeemAddDeviceCode(
    service,
    code.environmentId,
    pin,
    {
      code: code.code,
      device: mobileDeviceLabel(),
    },
    signal,
  );
}
