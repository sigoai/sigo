import {
  pushCredentialIssuedSchema,
  pushInstallationPath,
  pushInstallationSecretSchema,
  type GatewayCredential,
  type LiveActivityInstallation,
  type PushCredentialRequest,
} from "@sigo/notifications/contract";
import { getRandomBytesAsync, randomUUID } from "expo-crypto";
import {
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  deleteItemAsync,
  getItemAsync,
  setItemAsync,
} from "expo-secure-store";

import { isOfficial, officialService } from "./account/service-choice.ts";
import { liveActivityKey } from "./live-activity-key.ts";

// Custom service via official gateway (ADR-0007, SIGO-83): only the official app holds the APNs key for sh.sigo.app.
// When signed in to a custom service, the official app registers a push installation on the official gateway and obtains
// a push credential per computer, passing it along with the push registration to that computer.
// On iPhones supporting Live Activities, the installation ID is the Live Activity installation ID (the Widget uses it
// to locate the display key); other devices generate one separately. The installation secret stays on-device; the gateway stores only its hash.

const storage = { keychainAccessible: AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
const INSTALLATION_SLOT = "sigo.push-installation";
const secretSlot = (installation: string) => `sigo.push-installation-secret.${installation}`;

/** Service that currently routes push through the official gateway: when signed in to a custom service and the build includes the official service. */
function gatewayFor(service: URL): URL | undefined {
  if (!officialService || isOfficial(service)) return;
  return officialService;
}

async function installationId(): Promise<string> {
  const live = await liveActivityKey();
  if (live) return live.installation;
  const stored = await getItemAsync(INSTALLATION_SLOT, storage);
  if (stored) return stored;
  const installation = randomUUID();
  await setItemAsync(INSTALLATION_SLOT, installation, storage);
  return installation;
}

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

async function installation(create: boolean) {
  const id = await installationId();
  let secret = await getItemAsync(secretSlot(id), storage);
  if (!pushInstallationSecretSchema.safeParse(secret).success) {
    if (!create) return;
    secret = base64url(await getRandomBytesAsync(32));
    await setItemAsync(secretSlot(id), secret, storage);
  }
  return secret ? { id, secret } : undefined;
}

async function call(
  gateway: URL,
  path: string,
  method: "POST" | "PUT" | "DELETE",
  secret: string,
  body: object | undefined,
  signal?: AbortSignal,
) {
  return fetch(new URL(path, gateway), {
    method,
    headers: {
      Authorization: `Bearer ${secret}`,
      ...(body && { "Content-Type": "application/json" }),
    },
    ...(body && { body: JSON.stringify(body) }),
    ...(signal && { signal }),
  });
}

/**
 * Obtain an official gateway credential for a push registration (one computer).
 * Returns undefined when signed in to the official service, when no official service is configured in this build,
 * or when issuance fails: push still registers, and the computer sends via its original path (custom gateway or direct Expo).
 */
export async function gatewayCredentialFor(
  service: URL,
  request: PushCredentialRequest,
  signal: AbortSignal,
): Promise<GatewayCredential | undefined> {
  const gateway = gatewayFor(service);
  if (!gateway) return;
  try {
    const own = await installation(true);
    if (!own) return;
    const response = await call(
      gateway,
      pushInstallationPath(own.id, "credentials"),
      "POST",
      own.secret,
      request,
      signal,
    );
    if (!response.ok) {
      await response.body?.cancel();
      return;
    }
    const issued = pushCredentialIssuedSchema.safeParse(await response.json());
    return issued.success
      ? { gateway: gateway.origin, credential: issued.data.credential }
      : undefined;
  } catch (error) {
    if (signal.aborted) throw error;
    return;
  }
}

/**
 * When signed in to a custom service, register the Live Activity token with the official gateway (using the installation secret, not the account session).
 * Returns undefined if this service does not route through the official gateway so the caller registers to the service via account session;
 * returns null if it uses the official gateway but no installation secret exists yet.
 */
export async function registerLiveActivityWithGateway(
  service: URL,
  body: LiveActivityInstallation,
): Promise<Response | null | undefined> {
  const gateway = gatewayFor(service);
  if (!gateway) return;
  const own = await installation(true);
  if (!own) return null;
  return call(gateway, pushInstallationPath(own.id, "live-activity"), "PUT", own.secret, body);
}

/**
 * Sign out of a custom service account: delete the push installation on the official gateway so credentials held by all computers
 * become invalid, and rotate the local installation secret on this device.
 * Failure does not block sign-out (credentials can only send sealed reminders to this phone and will be replaced on next registration).
 */
export async function forgetGatewayInstallation(service: URL): Promise<void> {
  const gateway = gatewayFor(service);
  if (!gateway) return;
  try {
    const own = await installation(false);
    if (!own) return;
    const response = await call(
      gateway,
      pushInstallationPath(own.id),
      "DELETE",
      own.secret,
      undefined,
    );
    await response.body?.cancel();
    if (response.ok) await deleteItemAsync(secretSlot(own.id), storage);
  } catch {
    // Official gateway temporarily unreachable: credential remains until replaced by a new one on next registration.
  }
}
