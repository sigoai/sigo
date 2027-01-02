import assert from "node:assert/strict";

import type { TestAccount } from "./accounts.ts";
import type { TestService } from "./service.ts";

// Shared request helpers for the Workspace membership test files.

export const WEB = "https://web.test";

export function headers(token: string): Record<string, string> {
  return { Origin: WEB, "Content-Type": "application/json", Authorization: `Bearer ${token}` };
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

export async function createWorkspace(svc: TestService, owner: TestAccount, key = "PAY") {
  const response = await svc.fetch("/v1/workspaces", {
    method: "POST",
    headers: headers(owner.sessionToken),
    body: JSON.stringify({ name: "Payments", key, address: key.toLowerCase(), color: "tile-1" }),
  });
  assert.equal(response.status, 201);
  return json(response);
}

export function getWorkspace(svc: TestService, account: TestAccount, id: unknown) {
  return svc.fetch(`/v1/workspaces/${String(id)}`, { headers: headers(account.sessionToken) });
}

export function listMembers(svc: TestService, account: TestAccount, id: unknown) {
  return svc.fetch(`/v1/workspaces/${String(id)}/members`, {
    headers: headers(account.sessionToken),
  });
}
