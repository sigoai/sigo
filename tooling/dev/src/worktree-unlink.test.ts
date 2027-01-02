import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { generatePersonalAccessToken } from "@sigo/accounts/contract";
import {
  loadAccountLink,
  loadEnvironmentId,
  loginEnvironmentWithToken,
} from "@sigo/environment/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// `worktree-manager.sh remove` runs this CLI before deleting a worktree (SIGO-539). The tests drive the real CLI process
// against a scripted Service stub, so the HTTP requests and the printed lines are observed from outside.

// Each case starts Node and performs local HTTP requests, which can exceed Vitest's default under CI load.
vi.setConfig({ testTimeout: 30_000 });

const cli = fileURLToPath(new URL("./worktree-unlink.ts", import.meta.url));
const hooks = fileURLToPath(new URL("./source-hooks.ts", import.meta.url));
const ETAG = '"legacy-1000"';

let root: string;
let stateDirectory: string;
let server: Server | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-worktree-unlink-"));
  stateDirectory = join(root, ".scratch/dev/state");
});

afterEach(async () => {
  if (server) {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

interface Recorded {
  method: string;
  path: string;
  authorization: string | undefined;
  ifMatch: string | undefined;
}

interface StubBehavior {
  /** Whether `/v1/environment-link` reports the computer as linked. */
  linked: boolean;
  sessionStatus: number;
  accountId: string;
  deleteStatus: number;
}

interface Stub {
  service: string;
  requests: Recorded[];
  behavior: StubBehavior;
}

/** Starts a Service stub; `behavior` can change after linking to script the unlink scenario. */
async function startStub(): Promise<Stub> {
  const requests: Recorded[] = [];
  const behavior: StubBehavior = {
    linked: true,
    sessionStatus: 200,
    accountId: "account-1",
    deleteStatus: 204,
  };
  server = createServer((request, response) => {
    request.resume();
    const path = new URL(request.url ?? "/", "http://stub").pathname;
    const method = request.method ?? "GET";
    requests.push({
      method,
      path,
      authorization: request.headers.authorization,
      ifMatch: request.headers["if-match"],
    });
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      response
        .writeHead(status, { "Content-Type": "application/json", ...headers })
        .end(body === undefined ? undefined : JSON.stringify(body));
    const { linked, sessionStatus, accountId, deleteStatus } = behavior;
    if (path === "/v1/environment-link") return send(200, { linked }, linked ? { ETag: ETAG } : {});
    if (path === "/api/auth/get-session") {
      if (sessionStatus !== 200) return send(sessionStatus, { code: "REJECTED" });
      return send(200, {
        session: { id: "session-1", userId: accountId, expiresAt: Date.now() + 86_400_000 },
        user: { id: accountId, name: "Ada", email: "ada@example.test" },
        personalAccessToken: { id: "token-1", expiresAt: null },
      });
    }
    if (path === "/v1/account/environments" && method === "POST")
      return send(200, { environmentId: "linked" });
    if (path.startsWith("/v1/account/environments/") && method === "DELETE") {
      if (deleteStatus === 204) return send(204, undefined);
      return send(deleteStatus, { error: "unlink_pending" }, { "Retry-After": "60" });
    }
    return send(404, {});
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Stub has no port.");
  return { service: `http://127.0.0.1:${address.port}`, requests, behavior };
}

/** Link the worktree's computer through the public token login, then forget the setup requests. */
async function link({ service, requests, behavior }: Stub, scenario: Partial<StubBehavior> = {}) {
  const outcome = await loginEnvironmentWithToken({
    service: new URL(service),
    token: generatePersonalAccessToken(),
    stateDirectory,
    name: "feat-test",
    origin: { kind: "development", hostKey: "h".repeat(43), label: "feat-test" },
  });
  expect(outcome.kind).toBe("linked");
  requests.length = 0;
  Object.assign(behavior, scenario);
  return loadEnvironmentId(stateDirectory);
}

function writeToken(token = generatePersonalAccessToken(), service?: string) {
  writeFileSync(
    join(root, ".env.local"),
    `SIGO_TOKEN=${token}\n${service ? `SIGO_SERVICE_ORIGIN=${service}\n` : ""}`,
  );
  return token;
}

async function run(signal: AbortSignal) {
  const { SIGO_TOKEN: _token, SIGO_SERVICE_ORIGIN: _service, ...env } = process.env;
  const child = spawn(process.execPath, ["--import", hooks, cli, root], {
    env,
    signal,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const [code] = (await once(child, "close")) as [number | null];
  return { code, output };
}

test.for(["state", "login"])(
  "unlinks the computer in the %s profile",
  async (profile, { signal }) => {
    stateDirectory = join(root, ".scratch/dev", profile);
    const stub = await startStub();
    const { requests } = stub;
    const environmentId = await link(stub);
    const token = writeToken(generatePersonalAccessToken(), stub.service);

    const { code, output } = await run(signal);

    expect(code).toBe(0);
    const deletes = requests.filter((request) => request.method === "DELETE");
    expect(deletes).toEqual([
      {
        method: "DELETE",
        path: `/v1/account/environments/${environmentId}`,
        authorization: `Bearer ${token}`,
        ifMatch: ETAG,
      },
    ]);
    expect(output).toContain(`Unlinked computer ${environmentId}`);
    expect(output).not.toContain(token);
    expect(loadAccountLink(stateDirectory)?.unlinkedAt).toBeInstanceOf(Date);
  },
);

test("does not send the PAT to a linked Service that differs from the configured origin", async ({
  signal,
}) => {
  stateDirectory = join(root, ".scratch/dev/login");
  const stub = await startStub();
  await link(stub);
  const token = writeToken(generatePersonalAccessToken(), "https://api.sigo.sh");

  const { code, output } = await run(signal);

  expect(code).toBe(0);
  expect(stub.requests).toEqual([]);
  expect(output).toContain("the linked Service differs from SIGO_SERVICE_ORIGIN");
  expect(output).not.toContain(token);
});

test("skips with a notice when there is no SIGO_TOKEN", async ({ signal }) => {
  const stub = await startStub();
  const { requests } = stub;
  await link(stub);

  const { code, output } = await run(signal);

  expect(code).toBe(0);
  expect(requests).toEqual([]);
  expect(output).toContain("Skipped computer unlink: no SIGO_TOKEN");
});

test("skips with a notice when the worktree never linked a computer, without creating state", async ({
  signal,
}) => {
  const { requests } = await startStub();
  writeToken();

  const { code, output } = await run(signal);

  expect(code).toBe(0);
  expect(requests).toEqual([]);
  expect(output).toContain("Skipped computer unlink: this worktree never linked a computer");
  expect(existsSync(stateDirectory)).toBe(false);
});

test("skips with a notice when the computer is already gone on the Service", async ({ signal }) => {
  const stub = await startStub();
  const { requests } = stub;
  await link(stub, { linked: false });
  writeToken();

  const { code, output } = await run(signal);

  expect(code).toBe(0);
  expect(requests.some((request) => request.method === "DELETE")).toBe(false);
  expect(output).toContain("Skipped computer unlink: the computer is no longer linked");
});

test("skips with a notice when DELETE answers 404", async ({ signal }) => {
  await link(await startStub(), { deleteStatus: 404 });
  writeToken();

  const { code, output } = await run(signal);

  expect(code).toBe(0);
  expect(output).toContain("Skipped computer unlink: the computer is no longer linked");
});

test("skips with a notice when SIGO_TOKEN belongs to another account", async ({ signal }) => {
  const stub = await startStub();
  const { requests } = stub;
  await link(stub, { accountId: "account-2" });
  writeToken();

  const { code, output } = await run(signal);

  expect(code).toBe(0);
  expect(requests.some((request) => request.method === "DELETE")).toBe(false);
  expect(output).toContain("Skipped computer unlink: SIGO_TOKEN belongs to another account");
});

test.for([
  { name: "a Service error", options: { deleteStatus: 503 }, reason: "HTTP 503" },
  { name: "a rate limit", options: { deleteStatus: 429 }, reason: "rate limited" },
  { name: "a rejected token", options: { sessionStatus: 401 }, reason: "token rejected" },
])("warns with manual steps on $name", async ({ options, reason }, { signal }) => {
  const environmentId = await link(await startStub(), options);
  const token = writeToken();

  const { code, output } = await run(signal);

  expect(code).toBe(0);
  expect(output).toContain(`Warning: could not unlink computer ${environmentId}`);
  expect(output).toContain(reason);
  expect(output).toContain("Settings > Devices");
  expect(output).not.toContain(token);
  expect(loadAccountLink(stateDirectory)?.unlinkedAt).toBeUndefined();
});

test("warns with manual steps when the Service is unreachable", async ({ signal }) => {
  const environmentId = await link(await startStub());
  writeToken();
  const closed = once(server!, "close");
  server!.close();
  await closed;
  server = undefined;

  const { code, output } = await run(signal);

  expect(code).toBe(0);
  expect(output).toContain(`Warning: could not unlink computer ${environmentId}`);
  expect(output).toContain("unreachable");
});
