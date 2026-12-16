import type { ValidatedPublication } from "./server.ts";

async function digestBase64(input: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
}

export async function publicationDigest(input: ValidatedPublication): Promise<string> {
  const html = await digestBase64(input.html);
  return digestBase64(
    new Uint8Array(
      new TextEncoder().encode(
        JSON.stringify([
          input.id ?? null,
          input.title,
          input.sourceNote,
          html,
          ...(input.reason ? [input.reason] : []),
        ]),
      ),
    ),
  );
}
