// Secret invitation tokens (ADR-0052): 32 random bytes encoded as unpadded base64url for URLs, stored in D1 only as
// lowercase SHA-256 hex. Uses Web Crypto so the same code runs in Workers and Node.

import { INVITE_LINK_TOKEN_PREFIX } from "../contract.ts";

/** Generates a 32-byte cryptographically random URL-safe invitation token (43 base64url characters). */
export function generateInvitationToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** Generates a 32-byte cryptographically random URL-safe Invite link token prefixed with `lnk_`. */
export function generateInviteLinkToken(): string {
  return `${INVITE_LINK_TOKEN_PREFIX}${generateInvitationToken()}`;
}

/** Lowercase SHA-256 hex digest of an invitation token: the only form persisted in `workspace_invitations`. */
export async function hashInvitationToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Normalizes an email address for storage and case-insensitive matching. */
export function normalizeInvitationEmail(email: string): string {
  return email.trim().toLowerCase();
}
