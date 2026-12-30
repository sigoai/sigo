import { encodeBase64Url } from "./encoding.ts";

export const random = (): string => encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)));

export async function digest(value: string): Promise<string> {
  return encodeBase64Url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))),
  );
}
