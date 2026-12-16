import type { FollowUpIntent, SignedFollowUp } from "./follow-up-contract.ts";

export function followUpQuestion(input: FollowUpIntent): string {
  const { anchor } = input;
  const base: unknown[] = [
    input.id,
    input.followUpId,
    input.version,
    input.htmlDigest,
    input.sourceNoteDigest,
    [
      anchor.kind,
      anchor.path,
      anchor.quote,
      anchor.prefix,
      anchor.suffix,
      anchor.uniqueAtCapture,
      anchor.kind === "text" ? [anchor.start, anchor.end] : anchor.key,
    ],
    input.question,
  ];
  const hasExtendedContext =
    input.kind === "code-check" ||
    (input.commentQuotes !== undefined && input.commentQuotes.length > 0);
  if (hasExtendedContext) {
    base.push([
      input.kind ?? "question",
      (input.commentQuotes ?? []).map((quote) => [
        quote.workspaceId,
        quote.entryId,
        quote.threadId,
        quote.authorName,
        quote.anchorQuote,
        quote.messages.map((message) => [message.authorName, message.text]),
      ]),
    ]);
  }
  return JSON.stringify(base);
}

export function followUpAuthorizationBytes(
  accountId: string,
  intent: FollowUpIntent,
): Uint8Array<ArrayBuffer> {
  const json = JSON.stringify([
    "Sigo Explainer follow-up v1",
    accountId,
    intent.environmentId,
    intent.revision,
    followUpQuestion(intent),
  ]);
  return new Uint8Array(new TextEncoder().encode(json));
}

export function followUpSigningBytes(
  accountId: string,
  intent: FollowUpIntent & Pick<SignedFollowUp, "launch">,
): Uint8Array<ArrayBuffer> {
  const { launch } = intent;
  if (!launch) return followUpAuthorizationBytes(accountId, intent);
  const proof = JSON.stringify([
    "Sigo Explainer follow-up v2 selection",
    new TextDecoder().decode(followUpAuthorizationBytes(accountId, intent)),
    [launch.capability, launch.repositoryIdentity, launch.commit, launch.agent],
  ]);
  return new Uint8Array(new TextEncoder().encode(proof));
}

export function followUpBase64(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export async function followUpHash(text: string | Uint8Array<ArrayBuffer>): Promise<string> {
  const input = typeof text === "string" ? new TextEncoder().encode(text) : text;
  return followUpBase64(new Uint8Array(await crypto.subtle.digest("SHA-256", input)));
}

const p256Order = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

function signatureScalar(bytes: Uint8Array): bigint {
  let result = 0n;
  for (const byte of bytes) result = (result << 8n) | BigInt(byte);
  return result;
}

export function normalizeFollowUpSignature(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes.length !== 64) throw new Error("Unexpected follow-up signature format");
  const scalar = signatureScalar(bytes.subarray(32));
  if (scalar > p256Order / 2n) {
    let canonical = p256Order - scalar;
    for (let index = 63; index >= 32; index--) {
      bytes[index] = Number(canonical & 255n);
      canonical >>= 8n;
    }
  }
  return followUpBase64(bytes);
}

export async function verifyFollowUpProof(
  accountId: string,
  input: SignedFollowUp,
): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      input.publicKey,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const signature = Uint8Array.from(
      atob(input.signature.replaceAll("-", "+").replaceAll("_", "/")),
      (char) => char.charCodeAt(0),
    );
    if (signature.length !== 64 || signatureScalar(signature.subarray(32)) > p256Order / 2n)
      return false;
    return await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      signature,
      followUpSigningBytes(accountId, input),
    );
  } catch {
    // The request can supply a malformed point or signature.
    return false;
  }
}
