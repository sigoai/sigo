import assert from "node:assert/strict";

import { createTestAccount } from "./accounts.ts";
import type { TestService } from "./service.ts";

// Shared request/CORS helpers and the standard invitation fixture for the Workspace invitation test files.

export const WEB = "https://web.test";

export function headers(token?: string): Record<string, string> {
  return {
    Origin: WEB,
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export async function json(response: Response): Promise<Record<string, unknown>> {
  const value: unknown = await response.json();
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  return { ...value };
}

export async function array(response: Response): Promise<Record<string, unknown>[]> {
  assert.equal(response.status, 200);
  const value: unknown = await response.json();
  assert.ok(Array.isArray(value));
  return value.map((item: unknown) => {
    assert.ok(item && typeof item === "object");
    return Object.fromEntries(Object.entries(item));
  });
}

export function tokenFromEmailLink(link: string): string {
  const parsed = new URL(link);
  const match = /^\/join\/([^/?#]+)$/.exec(parsed.pathname);
  assert.ok(match?.[1], `Expected /join/<token> link, got ${link}`);
  return decodeURIComponent(match[1]);
}

export async function createWorkspace(
  svc: TestService,
  owner: { sessionToken: string },
  name = "Payments",
  key = "PAY",
) {
  const response = await svc.fetch("/v1/workspaces", {
    method: "POST",
    headers: headers(owner.sessionToken),
    body: JSON.stringify({ name, key, address: key.toLowerCase(), color: "tile-1" }),
  });
  assert.equal(response.status, 201);
  return json(response);
}

/** Boots the API Worker with the recording EmailSender and seeds the standard invitation accounts. */
export async function createInvitationFixture(service: TestService) {
  const d1 = await service.d1();
  const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
  const member = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
  const guest = await createTestAccount(d1, { name: "Sam", email: "sam@studio.dev" });
  const invitee = await createTestAccount(d1, { name: "Dana", email: "dana@example.com" });
  const other = await createTestAccount(d1, { name: "Alex", email: "alex@relay.icloud.com" });
  const workspace = await createWorkspace(service, owner);
  return { svc: service, d1, owner, member, guest, invitee, other, workspace };
}
