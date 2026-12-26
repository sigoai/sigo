import { expoClient, getCookie, storageAdapter } from "@better-auth/expo/client";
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

import { isOfficial, officialService } from "./service-choice.ts";
import {
  issuerBoundStorage,
  sessionStoragePrefix,
  type SessionStorage,
} from "./service-storage.ts";
import { sessionBearer } from "./session-bearer.ts";

// Mobile Account session (@better-auth/expo): sign-in starts in the app, the system browser handles third-party
// authorization, and the Service returns the session Set-Cookie via the `sigo://` deep link; expoClient saves
// the cookie in system secure storage. Other endpoints read the session token from it as a Bearer token.

function createClient(service: URL, storage: SessionStorage) {
  return createAuthClient({
    baseURL: new URL(ACCOUNT_AUTH_PATH, service).href,
    plugins: [
      expoClient({
        scheme: MOBILE_SCHEME,
        // Store each Service's session separately so switching Services and switching back preserves sign-in.
        storagePrefix: sessionStoragePrefix(service, officialService),
        storage,
        // Used only as cookie storage; the app reads session state directly via Bearer token.
        disableCache: true,
      }),
    ],
  });
}

/** One Service's session: the client and the adapter share one storage object so their writes stay ordered. */
function openSession(service: URL) {
  const prefix = sessionStoragePrefix(service, officialService);
  const storage = issuerBoundStorage(SecureStore, service, prefix);
  return { client: createClient(service, storage), storage: storageAdapter(storage) };
}

const sessions = new Map<string, ReturnType<typeof openSession>>();

function session(service: URL) {
  let existing = sessions.get(service.origin);
  if (!existing) {
    existing = openSession(service);
    sessions.set(service.origin, existing);
  }
  return existing;
}

function client(service: URL) {
  return session(service).client;
}

function sessionCookieKey(service: URL): string {
  return `${sessionStoragePrefix(service, officialService)}_cookie`;
}

/** Recheck the active cookie inside a synchronous account switch. */
export function readStoredBearer(service: URL): string | undefined {
  return sessionBearer(getCookie(session(service).storage.getItem(sessionCookieKey(service))));
}

/** Locally stored session token, or undefined when signed out. */
export async function readBearer(service: URL): Promise<string | undefined> {
  return sessionBearer(await client(service).getCookie());
}

/**
 * Opens the system browser to sign in; returns false if the user cancels or the provider declines.
 * After returning to `sigo://auth`, expoClient has already persisted the session.
 *
 * Official Service only: `sigo://auth?cookie=` does not say which Service issued the session, and the requested Service
 * chooses the page the browser opens. Another Service could start the official sign-in there and receive that session.
 */
export async function signIn(service: URL, provider: AccountProvider): Promise<boolean> {
  if (!isOfficial(service)) throw new Error("Browser sign-in needs the official Service.");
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

/** Redeem into isolated memory; the active Service cookie changes only when promoted. */
export async function redeemAddDeviceLogin(service: URL, token: string) {
  const values = new Map<string, string>();
  const getItem = (key: string) => values.get(key) ?? null;
  const setItem = (key: string, value: string) => {
    values.set(key, value);
  };
  const storage = {
    getItem,
    getItemAsync: async (key: string) => getItem(key),
    setItem,
    setItemAsync: async (key: string, value: string) => setItem(key, value),
  };
  const candidate = createClient(service, storage);
  // Let an in-flight redemption finish so an abandoned attempt can revoke a late session.
  const { error } = await candidate.$fetch(`${ADD_DEVICE_LOGIN_PATH}/redeem`, {
    method: "POST",
    body: { token },
  });
  if (error && error.status !== 401) throw new Error("Account Service unavailable.");
  const bearer = sessionBearer(await candidate.getCookie());
  const key = sessionCookieKey(service);
  const accountStorage = session(service).storage;
  const cookie = storageAdapter(storage).getItem(key);
  if (!bearer || !cookie) return;

  function writeVerified(value: string) {
    accountStorage.setItem(key, value);
    // Expo's synchronous adapter reports failed writes internally, so verify persistence here.
    if (accountStorage.getItem(key) !== value)
      throw new Error("Could not save the Account session.");
  }

  return {
    bearer,
    activate(selectService: () => boolean) {
      const previous = accountStorage.getItem(key) ?? "{}";
      try {
        writeVerified(cookie);
        if (!selectService()) throw new Error("Could not save the Service selection.");
      } catch (error) {
        if (accountStorage.getItem(key) !== previous) writeVerified(previous);
        throw error;
      }
    },
  };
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
