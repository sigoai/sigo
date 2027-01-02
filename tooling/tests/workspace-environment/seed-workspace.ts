import { z } from "zod";

import type { TestAccount } from "../../../apps/server/test/accounts.ts";
import type { fakeGitHub } from "../../../apps/server/test/fake-github.ts";
import type { TestService } from "../../../apps/server/test/service.ts";
import { signInOnWeb } from "../../../apps/server/test/web-sign-in.ts";
import { workspaceSchema } from "../../../contexts/workspaces/src/contract.ts";

// What every seeder needs: the account that the browser signs in to, API requests in its name, and a new Workspace.

const sessionSchema = z.object({
  user: z.object({ id: z.string(), name: z.string(), email: z.string() }),
});

let requests = 0;
/** Another documentation address (RFC 5737) per request: a seed sends more requests than one client may in a minute. */
export function nextClientIp(): string {
  requests += 1;
  return `203.0.113.${(requests % 254) + 1}`;
}

/** Sends a GET, or a POST when there is a body, and throws the Service's answer when it refuses. */
export async function seedRequest(
  service: TestService,
  token: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  const response = await service.fetch(path, {
    ip: nextClientIp(),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
  });
  if (!response.ok)
    throw new Error(`${path} answered ${response.status}: ${await response.text()}`);
  return response;
}

/** The account behind "Continue with GitHub", created by a real sign-in. */
export async function signInSeedAccount(
  service: TestService,
  github: ReturnType<typeof fakeGitHub>,
): Promise<TestAccount> {
  const sessionToken = await signInOnWeb(service, github);
  const session = await seedRequest(service, sessionToken, "/api/auth/get-session");
  const { user } = sessionSchema.parse(await session.json());
  return { accountId: user.id, name: user.name, email: user.email, sessionToken };
}

/** Creates a Workspace and returns its id. */
export async function createSeedWorkspace(
  service: TestService,
  owner: TestAccount,
  workspace: { name: string; key: string; color: "tile-1" | "tile-2" },
): Promise<string> {
  const created = await seedRequest(service, owner.sessionToken, "/v1/workspaces", {
    ...workspace,
    address: workspace.key.toLowerCase(),
  });
  return workspaceSchema.parse(await created.json()).id;
}
