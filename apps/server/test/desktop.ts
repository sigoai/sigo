import { createHash, randomBytes } from "node:crypto";

/** PKCE parameters generated when desktop initiates sign-in (RFC 7636 S256). */
export function createDesktopPkce() {
  const verifier = randomBytes(32).toString("base64url");
  return {
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
  };
}
