import {
  hostDaemonChallengeMessage,
  ENVIRONMENT_REQUEST_MAX_SKEW_MS,
  ENVIRONMENT_REQUEST_SCHEME,
  environmentLinkMessage,
  environmentRequestMessage,
} from "../contract.ts";

function decodeBase64Url(value: string) {
  return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (char) =>
    char.charCodeAt(0),
  );
}

/**
 * Verifies the proof of key possession for registering an EnvironmentLink: an ECDSA P-256 signature from the environment private key over environmentLinkMessage.
 * Returns false (fail closed) if the public key is not a valid curve point, the signature is malformed, or verification fails.
 */
export function verifyEnvironmentLinkProof(input: {
  serviceOrigin: string;
  accountId: string;
  environmentId: string;
  publicKey: string;
  proof: string;
}): Promise<boolean> {
  return verifyEnvironmentSignature(
    input.publicKey,
    input.proof,
    environmentLinkMessage(input.serviceOrigin, input.accountId, input.environmentId),
  );
}

/**
 * Verifies Host daemon's response to a Relay challenge: signature of hostDaemonChallengeMessage using the registered environment public key.
 * Also fails closed.
 */
export function verifyHostDaemonChallenge(input: {
  environmentId: string;
  publicKey: string;
  nonce: string;
  proof: string;
  standby?: boolean | undefined;
}): Promise<boolean> {
  return verifyEnvironmentSignature(
    input.publicKey,
    input.proof,
    hostDaemonChallengeMessage(input.environmentId, input.nonce, input.standby),
  );
}

/**
 * Verifies an environment-signed HTTP request (`ENVIRONMENT_REQUEST_SCHEME`): verifies method, path, timestamp, and body digest using the registered environment public key.
 * Returns false (fail closed) if the header is missing, malformed, outside the timestamp window, or fails verification. `body` is the raw request body already read.
 */
export async function verifyEnvironmentRequest(input: {
  publicKey: string;
  method: string;
  path: string;
  authorization: string | null;
  body: string;
  now?: number;
}): Promise<boolean> {
  const [scheme, credential] = (input.authorization ?? "").split(" ");
  const match = /^(\d{13})\.([A-Za-z0-9_-]{40,200})$/.exec(credential ?? "");
  if (scheme !== ENVIRONMENT_REQUEST_SCHEME || !match) return false;
  const timestamp = Number(match[1]);
  if (Math.abs((input.now ?? Date.now()) - timestamp) > ENVIRONMENT_REQUEST_MAX_SKEW_MS)
    return false;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input.body));
  return verifyEnvironmentSignature(
    input.publicKey,
    match[2]!,
    environmentRequestMessage({
      method: input.method,
      path: input.path,
      timestamp,
      bodyDigest: encodeBase64Url(new Uint8Array(digest)),
    }),
  );
}

function encodeBase64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

async function verifyEnvironmentSignature(publicKey: string, signature: string, message: string) {
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      decodeBase64Url(publicKey),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      decodeBase64Url(signature),
      new TextEncoder().encode(message),
    );
  } catch {
    // Unparseable public key or signature: treat proof as invalid.
    return false;
  }
}
