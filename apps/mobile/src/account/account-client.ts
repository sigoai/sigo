import { expoClient } from "@better-auth/expo/client";
import { accountDeletionError } from "@sigo/accounts/client";
import {
  ACCOUNT_AUTH_PATH,
  ADD_DEVICE_LOGIN_PATH,
  APPLE_NATIVE_SIGN_IN_PATH,
  MOBILE_SCHEME,
  type AccountProvider,
  type AppleNativeSignIn,
} from "@sigo/accounts/contract";
import { createAuthClient } from "better-auth/client";
import * as AppleAuthentication from "expo-apple-authentication";
import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from "expo-crypto";
import * as SecureStore from "expo-secure-store";

import { officialService } from "./service-choice.ts";
import { sessionStoragePrefix } from "./service-storage.ts";
import { sessionBearer } from "./session-bearer.ts";

// Mobile Account session (@better-auth/expo): sign-in starts in the app, the system browser handles third-party
// authorization, and the Service returns the session Set-Cookie via the `sigo://` deep link; expoClient saves
// the cookie in system secure storage. Other endpoints read the session token from it as a Bearer token.

function createClient(service: URL) {
  return createAuthClient({
    baseURL: new URL(ACCOUNT_AUTH_PATH, service).href,
    plugins: [
      expoClient({
        scheme: MOBILE_SCHEME,
        // Store each Service's session separately so switching Services and switching back preserves sign-in.
        storagePrefix: sessionStoragePrefix(service, officialService),
        storage: SecureStore,
        // Used only as cookie storage; the app reads session state directly via Bearer token.
        disableCache: true,
      }),
    ],
  });
}

type Client = ReturnType<typeof createClient>;
const clients = new Map<string, Client>();

function client(service: URL) {
  let existing = clients.get(service.origin);
  if (!existing) {
    existing = createClient(service);
    clients.set(service.origin, existing);
  }
  return existing;
}

/** Locally stored session token, or undefined when signed out. */
export async function readBearer(service: URL): Promise<string | undefined> {
  return sessionBearer(await client(service).getCookie());
}

/**
 * Opens the system browser to sign in; returns false if the user cancels or the provider declines.
 * After returning to `sigo://auth`, expoClient has already persisted the session.
 */
export async function signIn(service: URL, provider: AccountProvider): Promise<boolean> {
  await client(service).signIn.social({ provider, callbackURL: "/auth" });
  return !!(await readBearer(service));
}

/**
 * Native iOS Sign in with Apple: after system sheet authorization, sends identityToken, authorizationCode,
 * and raw nonce to the Service in exchange for a session (Apple receives SHA-256 of the nonce).
 * Returns false if cancelled. The response Set-Cookie is persisted by expoClient.
 */
export async function signInWithApple(service: URL): Promise<boolean> {
  const nonce = randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
  let credential: AppleAuthentication.AppleAuthenticationCredential;
  try {
    credential = await AppleAuthentication.signInAsync({
      requestedScopes: [
        AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
        AppleAuthentication.AppleAuthenticationScope.EMAIL,
      ],
      nonce: await digestStringAsync(CryptoDigestAlgorithm.SHA256, nonce),
    });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ERR_REQUEST_CANCELED")
      return false;
    throw error;
  }
  const { identityToken, authorizationCode, fullName } = credential;
  if (!identityToken || !authorizationCode) return false;
  const body: AppleNativeSignIn = {
    identityToken,
    nonce,
    authorizationCode,
    ...(fullName?.givenName && { givenName: fullName.givenName }),
    ...(fullName?.familyName && { familyName: fullName.familyName }),
  };
  await client(service).$fetch(APPLE_NATIVE_SIGN_IN_PATH, { method: "POST", body });
  return !!(await readBearer(service));
}

/**
 * QR sign-in: redeems the one-time login handoff token from the "Add phone" QR code to obtain a new session
 * for the same Account; expoClient persists the response Set-Cookie. Returns false if invalid, used, or expired.
 */
export async function signInWithAddDeviceLogin(service: URL, token: string): Promise<boolean> {
  const { error } = await client(service).$fetch(`${ADD_DEVICE_LOGIN_PATH}/redeem`, {
    method: "POST",
    body: { token },
  });
  return !error && !!(await readBearer(service));
}

export { AppleRevokeError, StaleSessionError } from "@sigo/accounts/client";

/**
 * Delete Account (App Store Review Guideline 5.1.1(v)): the Service revokes the Apple token, unlinks all computers,
 * and deletes Account data. A successful response clears the session cookie, and expoClient clears the local session.
 * Never retries automatically when the outcome is unknown.
 */
export async function deleteAccount(service: URL): Promise<void> {
  const { error } = await client(service).$fetch("/delete-user", { method: "POST", body: {} });
  if (error) throw accountDeletionError(error.status, error);
}

/** Sign out: revokes the session on the server and clears the local cookie. Already-expired sessions count as signed out. */
export async function signOut(service: URL): Promise<void> {
  await client(service).signOut();
}
