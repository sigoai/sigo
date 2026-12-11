import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { generatePersonalAccessToken } from "@sigo/accounts/contract";
import { ACCOUNT_ENVIRONMENTS_PATH } from "@sigo/relay/contract";
import { afterEach, beforeEach, expect, test } from "vitest";

// `sigo computer link --token` / `SIGO_TOKEN` against a scripted Service stub that records every request, so the CLI's input
// handling (flag, env, stdin, precedence) and its no-network guarantee for malformed tokens are visible from outside.
// The Miniflare seam for the same command lives in tooling/tests/token-login.spec.ts.

const main = fileURLToPath(new URL("../../cli/src/main.ts", import.meta.url));
const DAY_MS = 24 * 60 * 60 * 1000;

let root: string;
let server: Server | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-token-login-"));
});

afterEach(async () => {
  if (server) {
    const closed = once(server, "close");
    server.close();
    await closed;
  }
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

interface Recorded {
  method: string;
  path: string;
  authorization: string | undefined;
}

interface StubOptions {
  /** Status of `/api/auth/get-session`; 401 simulates an expired, revoked, or foreign token. */
  sessionStatus?: number;
  /** `personalAccessToken.expiresAt` in the get-session reply. */
  tokenExpiresAt?: number | null;
}

async function startStub({ sessionStatus = 200, tokenExpiresAt = null }: StubOptions = {}) {
  const requests: Recorded[] = [];
  server = createServer((request, response) => {
    request.resume();
    const path = new URL(request.url ?? "/", "http://stub").pathname;
    requests.push({
      method: request.method ?? "GET",
      path,
      authorization: request.headers.authorization,
    });
    const send = (status: number, body: unknown) =>
      response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    if (path === "/api/auth/get-session") {
      if (sessionStatus !== 200)
        return send(sessionStatus, { code: "INVALID_PERSONAL_ACCESS_TOKEN" });
      return send(200, {
        session: { id: "session-1", userId: "account-1", expiresAt: Date.now() + DAY_MS },
        user: { id: "account-1", name: "Ada Lovelace", email: "ada@example.test" },
        personalAccessToken: { id: "token-1", expiresAt: tokenExpiresAt },
      });
    }
    if (path === ACCOUNT_ENVIRONMENTS_PATH && request.method === "POST")
      return send(200, { environmentId: "environment-1" });
    return send(404, {});
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Stub has no port.");
  return { service: `http://127.0.0.1:${address.port}`, requests };
}

function runLogin(
  service: string,
  args: string[],
  { env = {}, stdin }: { env?: Record<string, string>; stdin?: string } = {},
) {
  const { SIGO_TOKEN: _inherited, ...inherited } = process.env;
  const child = spawn(
    process.execPath,
    ["--conditions=@sigo/source", main, "computer", "link", ...args],
    {
      env: {
        ...inherited,
        HOME: root,
        SIGO_STATE_DIR: join(root, "state"),
        SIGO_SERVICE_ORIGIN: service,
        ...env,
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
  child.stdin.end(stdin ?? "");
  return once(child, "exit").then(([code]) => ({ code: code as number | null, stdout, stderr }));
}

/** Change one character of the random part so only the checksum no longer matches. */
function withBadChecksum(token: string) {
  const index = 12;
  const replacement = token[index] === "a" ? "b" : "a";
  return token.slice(0, index) + replacement + token.slice(index + 1);
}

test("--token links this computer with the token alone: no Device code, no sign-out, token never printed", async () => {
  const { service, requests } = await startStub();
  const token = generatePersonalAccessToken();

  const result = await runLogin(service, ["--token", token]);

  expect(result).toMatchObject({ code: 0 });
  expect(result.stdout).toContain(
    "This computer is linked to account Ada Lovelace (ada@example.test).",
  );
  expect(result.stdout + result.stderr).not.toContain(token);
  expect(requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
    "GET /api/auth/get-session",
    `POST ${ACCOUNT_ENVIRONMENTS_PATH}`,
  ]);
  expect(requests.every(({ authorization }) => authorization === `Bearer ${token}`)).toBe(true);
});

test("SIGO_TOKEN is used when --token is absent", async () => {
  const { service, requests } = await startStub();
  const token = generatePersonalAccessToken();

  const result = await runLogin(service, [], { env: { SIGO_TOKEN: token } });

  expect(result).toMatchObject({ code: 0 });
  expect(requests.map(({ path }) => path)).not.toContain("/api/auth/device/code");
  expect(requests[0]?.authorization).toBe(`Bearer ${token}`);
});

test("--token without a value reads the token from stdin and wins over SIGO_TOKEN", async () => {
  const { service, requests } = await startStub();
  const token = generatePersonalAccessToken();
  const other = generatePersonalAccessToken();

  const result = await runLogin(service, ["--token"], {
    env: { SIGO_TOKEN: other },
    stdin: `${token}\n`,
  });

  expect(result).toMatchObject({ code: 0 });
  expect(new Set(requests.map(({ authorization }) => authorization))).toEqual(
    new Set([`Bearer ${token}`]),
  );
});

test("an explicit --token value wins over SIGO_TOKEN", async () => {
  const { service, requests } = await startStub();
  const token = generatePersonalAccessToken();

  const result = await runLogin(service, [`--token=${token}`], {
    env: { SIGO_TOKEN: "not-a-token" },
  });

  expect(result).toMatchObject({ code: 0 });
  expect(requests[0]?.authorization).toBe(`Bearer ${token}`);
});

test("malformed and checksum-failing tokens fail locally with a clear error and no request", async () => {
  const { service, requests } = await startStub();

  const malformed = await runLogin(service, ["--token", "sigo_pat_short"]);
  expect(malformed.code).toBe(1);
  expect(malformed.stderr).toContain("This is not a Sigo personal access token.");

  const mistyped = await runLogin(service, [], {
    env: { SIGO_TOKEN: withBadChecksum(generatePersonalAccessToken()) },
  });
  expect(mistyped.code).toBe(1);
  expect(mistyped.stderr).toContain("This personal access token is mistyped");

  const empty = await runLogin(service, ["--token"], { stdin: "\n" });
  expect(empty.code).toBe(2);
  expect(empty.stderr).toContain("No token on stdin.");

  expect(requests).toEqual([]);
});

test("a token the Service rejects (401) asks the user to create a new token and links nothing", async () => {
  const { service, requests } = await startStub({ sessionStatus: 401 });

  const result = await runLogin(service, ["--token", generatePersonalAccessToken()]);

  expect(result.code).toBe(3);
  expect(result.stderr).toContain(
    "This personal access token is expired, revoked, or was not issued by this service.",
  );
  expect(result.stderr).toContain("Create a new token");
  expect(requests.map(({ path }) => path)).toEqual(["/api/auth/get-session"]);
});

test("a rate-limited sign-in (429) says to retry in a minute instead of calling the token invalid", async () => {
  const { service, requests } = await startStub({ sessionStatus: 429 });

  const result = await runLogin(service, ["--token", generatePersonalAccessToken()]);

  expect(result.code).toBe(1);
  expect(result.stderr).toContain("retry in a minute");
  expect(result.stderr).not.toContain("did not accept personal access tokens");
  expect(result.stderr).not.toContain("expired, revoked");
  expect(requests.map(({ path }) => path)).toEqual(["/api/auth/get-session"]);
});

test("a token that expires within 7 days prints a warning; a later expiry does not", async () => {
  const soon = await startStub({ tokenExpiresAt: Date.now() + 3 * DAY_MS - 60_000 });
  const warned = await runLogin(soon.service, ["--token", generatePersonalAccessToken()]);
  expect(warned).toMatchObject({ code: 0 });
  expect(warned.stderr).toContain("Warning: this personal access token expires in 3 days");

  if (server) {
    const closed = once(server, "close");
    server.close();
    await closed;
  }
  const later = await startStub({ tokenExpiresAt: Date.now() + 30 * DAY_MS });
  const quiet = await runLogin(later.service, ["--token", generatePersonalAccessToken()], {
    env: { SIGO_STATE_DIR: join(root, "later-state") },
  });
  expect(quiet).toMatchObject({ code: 0 });
  expect(quiet.stderr).not.toContain("Warning");
});
