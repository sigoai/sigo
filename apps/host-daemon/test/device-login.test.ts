import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loginEnvironment } from "@sigo/environment/server";
import { afterEach, beforeEach, expect, test } from "vitest";

// Protocol fixture for `sigo login`: a local HTTP server acts as the account service, returning scripted device codes, polling, session, and registration.
// When the account service (better-auth) rate-limits with 429 and X-Retry-After, the body lacks RFC 8628's error field; CLI must back off and keep polling.

let root: string;
let server: Server | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-device-login-"));
});

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

type TokenReply = { status: number; headers?: Record<string, string>; body: unknown };

function send(response: ServerResponse, status: number, body: unknown, headers = {}) {
  response.writeHead(status, { "Content-Type": "application/json", ...headers });
  response.end(JSON.stringify(body));
}

async function drain(request: IncomingMessage) {
  for await (const chunk of request) void chunk;
}

/** Start a stub account service: `/device/token` returns `tokenReplies` in order and records each poll timestamp. */
async function startFakeService(tokenReplies: TokenReply[]) {
  const polls: number[] = [];
  server = createServer((request, response) => {
    void drain(request).then(() => {
      const origin = `http://${request.headers.host}`;
      switch (request.url) {
        case "/api/auth/device/code":
          return send(response, 200, {
            device_code: "device-code",
            user_code: "ABCD2345",
            verification_uri: `${origin}/device`,
            verification_uri_complete: `${origin}/device?user_code=ABCD2345`,
            expires_in: 600,
            interval: 1,
          });
        case "/api/auth/device/token": {
          polls.push(Date.now());
          const reply = tokenReplies.shift() ?? { status: 500, body: {} };
          return send(response, reply.status, reply.body, reply.headers);
        }
        case "/api/auth/get-session":
          return send(response, 200, {
            user: { id: "account-1", name: "Ada Lovelace", email: "ada@example.test" },
            session: { expiresAt: new Date(Date.now() + 60_000).toISOString() },
          });
        case "/v1/account/environments":
          return send(response, 200, { environmentId: "environment-1" });
        case "/api/auth/sign-out":
          return send(response, 200, { success: true });
        default:
          return send(response, 404, {});
      }
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fake service has no port.");
  return { service: new URL(`http://127.0.0.1:${address.port}`), polls };
}

const rateLimited: TokenReply = {
  status: 429,
  headers: { "X-Retry-After": "2" },
  body: { message: "Too many requests. Please try again later." },
};

test("轮询被限流（429）时按 X-Retry-After 退避后继续，拿到 token 后登记成功", async () => {
  const { service, polls } = await startFakeService([
    { status: 400, body: { error: "authorization_pending" } },
    rateLimited,
    { status: 200, body: { access_token: "session-token", token_type: "Bearer" } },
  ]);

  const outcome = await loginEnvironment({
    service,
    stateDirectory: join(root, "state"),
    name: "test-mac",
    onCode: () => {},
  });

  expect(outcome).toEqual({
    kind: "linked",
    account: { id: "account-1", name: "Ada Lovelace", email: "ada@example.test" },
  });
  expect(polls).toHaveLength(3);
  // Wait at least the 2 seconds specified by the service after 429 before polling again.
  expect(polls[2]! - polls[1]!).toBeGreaterThanOrEqual(2000);
});
