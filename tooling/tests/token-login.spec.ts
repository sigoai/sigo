import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { hostname } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { signInOnWeb } from "../../apps/server/test/web-sign-in.ts";
import {
  createdPersonalAccessTokenSchema,
  generatePersonalAccessToken,
} from "../../contexts/accounts/src/contract.ts";
import { normalizeComputerName } from "../../contexts/environment/src/contract.ts";
import { accountEnvironmentsSchema } from "../../contexts/relay/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { runHostDaemon, runSigo, runSigoCapture } from "./host-daemon-fixture.ts";

// `sigo computer link --token` / `SIGO_TOKEN` (ADR-0050) against a local Service (Miniflare + applied migrations): the real
// Host daemon CLI links this computer with a Personal access token created over HTTP by a fake-GitHub OAuth session,
// without any Device code. Asserts only external behavior: exit code and output, the Account's computer list,
// and the files left in the state directory.

const WEB_ORIGIN = "https://web.test";

let service: TestService | undefined;
let root: string | undefined;

test.afterEach(async () => {
  await service?.dispose();
  if (root) rmSync(root, { recursive: true, force: true });
  service = undefined;
  root = undefined;
});

test.use({ trace: "off" });
test.setTimeout(60_000);

async function signedInService() {
  const github = fakeGitHub();
  const started = await startLocalService({ webOrigin: WEB_ORIGIN, github });
  service = started.service;
  const session = await signInOnWeb(started.service, github);
  return { service: started.service, session };
}

async function createToken(target: TestService, session: string, expiresInDays: number | null) {
  const response = await target.fetch("/api/auth/personal-access-token/create", {
    method: "POST",
    headers: { Authorization: `Bearer ${session}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "headless server", expiresInDays }),
  });
  expect(response.status).toBe(200);
  return createdPersonalAccessTokenSchema.parse(await response.json());
}

async function computers(target: TestService, session: string) {
  const response = await target.fetch("/v1/account/environments", {
    headers: { Authorization: `Bearer ${session}` },
  });
  expect(response.status).toBe(200);
  return accountEnvironmentsSchema.parse(await response.json()).environments;
}

function loginEnv(origin: string, stateDirectory: string, extra: Record<string, string> = {}) {
  const { SIGO_TOKEN: _inherited, ...inherited } = process.env;
  root ??= mkdtempSync("/tmp/hb-token-login-");
  return {
    ...inherited,
    HOME: root,
    SIGO_STATE_DIR: join(root, stateDirectory),
    SIGO_SERVICE_ORIGIN: origin,
    ...extra,
  };
}

/** Every file under `directory`, recursively, so the test can prove no credential was written anywhere. */
function filesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

test("--token links this computer without a Device code; the computer is listed and no Account credential stays local", async () => {
  const { service: target, session } = await signedInService();
  const token = await createToken(target, session, 30);

  const result = runSigo(
    loginEnv(target.origin.origin, "state"),
    "computer",
    "link",
    "--token",
    token.token,
  );

  expect(result.code, result.output).toBe(0);
  expect(result.output).toContain("This computer is linked to account");
  expect(result.output).not.toContain("Device code");
  expect(result.output.includes(token.token)).toBe(false);
  expect(result.output).not.toContain("Warning: this personal access token expires");
  const listed = await computers(target, session);
  expect(listed.map(({ name }) => name)).toEqual([normalizeComputerName(hostname())]);

  // Local state holds only the account link: the token appears in no file under HOME.
  const files = filesUnder(root ?? "");
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) expect(readFileSync(file).includes(token.token), file).toBe(false);

  // No sign-out: the token keeps working for the caller's other automation.
  const session2 = await target.fetch("/api/auth/get-session", {
    headers: { Authorization: `Bearer ${token.token}` },
  });
  expect(session2.status).toBe(200);
});

test("SIGO_TOKEN links a computer, and --token from stdin takes precedence over SIGO_TOKEN", async () => {
  const { service: target, session } = await signedInService();
  const token = await createToken(target, session, null);

  const fromEnv = runSigo(
    loginEnv(target.origin.origin, "env-state", { SIGO_TOKEN: token.token }),
    "computer",
    "link",
  );
  expect(fromEnv.code, fromEnv.output).toBe(0);

  // A malformed SIGO_TOKEN would fail locally, so success proves the stdin token was used.
  const fromStdin = runSigoCapture(
    loginEnv(target.origin.origin, "stdin-state", { SIGO_TOKEN: "sigo_pat_wrong" }),
    ["computer", "link", "--token", "--json"],
    `${token.token}\n`,
  );
  expect(fromStdin.code, fromStdin.output).toBe(0);
  expect(fromStdin.output.includes(token.token)).toBe(false);
  expect(JSON.parse(fromStdin.stdout)).toMatchObject({
    schemaVersion: 1,
    type: "computer_link",
    account: { name: "Ada Lovelace" },
  });
  expect(await computers(target, session)).toHaveLength(2);
});

test("whoami uses SIGO_TOKEN for this process without writing to disk", async () => {
  const { service: target, session } = await signedInService();
  const token = await createToken(target, session, null);
  const env = loginEnv(target.origin.origin, "account-state");
  const result = runSigoCapture({ ...env, SIGO_TOKEN: token.token }, ["whoami", "--json"]);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    schemaVersion: 1,
    type: "whoami",
    account: { name: "Ada Lovelace" },
    source: "environment",
  });
  expect(result.output.includes(token.token)).toBe(false);
  expect(filesUnder(root ?? "")).toEqual([]);
  expect(await computers(target, session)).toEqual([]);
  expect(runSigo(env, "whoami").code).toBe(3);
});

test("a malformed or mistyped token fails locally with a clear error and sends no request", async () => {
  let requests = 0;
  const counter = createServer((request, response) => {
    requests += 1;
    request.resume();
    response.writeHead(500).end();
  });
  counter.listen(0, "127.0.0.1");
  await once(counter, "listening");
  try {
    const address = counter.address();
    if (!address || typeof address === "string") throw new Error("Counter has no port.");
    const origin = `http://127.0.0.1:${address.port}`;

    const malformed = runSigo(
      loginEnv(origin, "state"),
      "computer",
      "link",
      "--token",
      "sigo_pat_123",
    );
    expect(malformed.code).toBe(1);
    expect(malformed.output).toContain("This is not a Sigo personal access token.");

    const valid = generatePersonalAccessToken();
    const mistyped = `${valid.slice(0, 12)}${valid[12] === "a" ? "b" : "a"}${valid.slice(13)}`;
    const checksum = runSigo(
      loginEnv(origin, "state", { SIGO_TOKEN: mistyped }),
      "computer",
      "link",
    );
    expect(checksum.code).toBe(1);
    expect(checksum.output).toContain("This personal access token is mistyped");

    expect(requests).toBe(0);
  } finally {
    const closed = once(counter, "close");
    counter.close();
    await closed;
  }
});

test("a revoked token is rejected by the Service with a prompt to create a new token", async () => {
  const { service: target, session } = await signedInService();
  const token = await createToken(target, session, 90);
  const revoked = await target.fetch("/api/auth/personal-access-token/revoke", {
    method: "POST",
    headers: { Authorization: `Bearer ${session}`, "Content-Type": "application/json" },
    body: JSON.stringify({ id: token.id }),
  });
  expect(revoked.status).toBe(200);

  const result = runSigo(
    loginEnv(target.origin.origin, "state"),
    "computer",
    "link",
    "--token",
    token.token,
  );

  expect(result.code).toBe(3);
  expect(result.output).toContain("expired, revoked, or was not issued by this service");
  expect(result.output).toContain("Create a new token");
  expect(await computers(target, session)).toEqual([]);
});

test("a token expiring within 7 days still links but prints a warning", async () => {
  const { service: target, session } = await signedInService();
  const token = await createToken(target, session, 7);

  const result = runSigo(
    loginEnv(target.origin.origin, "state"),
    "computer",
    "link",
    "--token",
    token.token,
  );

  expect(result.code, result.output).toBe(0);
  expect(result.output).toContain("Warning: this personal access token expires in 7 days");
  expect(await computers(target, session)).toHaveLength(1);
});

test("compiled Computer commands distinguish this Computer from other account links", async () => {
  const { service: target, session } = await signedInService();
  const { token } = await createToken(target, session, null);
  const local = loginEnv(target.origin.origin, "local", {
    SIGO_TOKEN: token,
    SIGO_COMPUTER_NAME: "Studio",
    SIGO_ALLOW_REMOTE_WRITES: "0",
  });
  const remote = loginEnv(target.origin.origin, "remote", {
    SIGO_TOKEN: token,
    SIGO_COMPUTER_NAME: "Studio Mini",
  });
  for (const env of [local, remote]) {
    const linked = runSigoCapture(env, ["computer", "link", "--json"]);
    expect(linked.code, linked.output).toBe(0);
    expect(JSON.parse(linked.stdout)).toMatchObject({ schemaVersion: 1, type: "computer_link" });
  }

  const list = runSigoCapture(local, ["computer", "list", "--json"]);
  expect(list.code, list.output).toBe(0);
  expect(JSON.parse(list.stdout)).toMatchObject({
    schemaVersion: 1,
    type: "computer_list",
    computers: [
      { name: "Studio", local: true, online: false },
      { name: "Studio Mini", local: false, online: false },
    ],
  });

  const cli = (env: NodeJS.ProcessEnv, ...args: string[]) => {
    const result = runSigoCapture(env, [...args, "--json"]);
    return { code: result.code, body: JSON.parse(result.stdout) as unknown };
  };
  const core = await startCore(join(local.HOME ?? "", "core"), "computer-cli-probe");
  const daemon = runHostDaemon({ ...local, HC_SOCKET: core.socketPath, SIGO_PORT: "0" }, 10_000);
  try {
    await daemon.origin;
    await expect
      .poll(() => cli(remote, "computer", "view", "Studio"))
      .toMatchObject({
        code: 0,
        body: { type: "computer_view", computer: { name: "Studio", local: false, online: true } },
      });
    expect(cli(local, "device", "list", "--computer", "Studio")).toMatchObject({
      code: 0,
      body: { type: "devices", devices: [] },
    });
    expect(cli(remote, "device", "list", "--computer", "Studio")).toMatchObject({
      code: 5,
      body: { error: { code: "computer_offline", next: "sigo status" } },
    });
    for (const action of ["approve", "revoke"]) {
      expect(
        cli(remote, "device", action, "12345678", "--computer", "Studio", "--yes"),
      ).toMatchObject({
        code: 7,
        body: { error: { code: "remote_write_disabled" } },
      });
    }
  } finally {
    try {
      await daemon.stop();
    } finally {
      await core.stop();
    }
  }

  expect(cli(local, "computer", "view")).toMatchObject({
    code: 0,
    body: { type: "computer_view", computer: { name: "Studio", local: true } },
  });
  expect(cli(local, "computer", "view", "studio m")).toMatchObject({
    code: 0,
    body: { type: "computer_view", computer: { name: "Studio Mini", local: false } },
  });
  expect(cli(local, "computer", "view", "stu")).toMatchObject({
    code: 2,
    body: { error: { code: "usage", message: expect.stringContaining("Studio Mini") } },
  });
  expect(cli(local, "computer", "rename", "Studio", "Build Studio")).toMatchObject({
    code: 0,
    body: { type: "computer_rename", id: expect.any(String), name: "Build Studio" },
  });
  expect(cli(remote, "computer", "view", "Build Studio")).toMatchObject({
    code: 0,
    body: { type: "computer_view", computer: { name: "Build Studio", local: false } },
  });

  expect(cli(local, "computer", "rename", "Studio Mini", "Travel")).toMatchObject({
    code: 7,
    body: { error: { code: "remote_write_disabled" } },
  });
  expect(cli(local, "computer", "unlink", "Studio Mini", "--yes")).toMatchObject({
    code: 7,
    body: { error: { code: "remote_write_disabled" } },
  });
  const optedIn = { ...local, SIGO_ALLOW_REMOTE_WRITES: "1" };
  expect(cli(optedIn, "computer", "rename", "Studio Mini", "Travel")).toMatchObject({
    code: 0,
    body: { type: "computer_rename", name: "Travel" },
  });
  expect(cli(optedIn, "computer", "unlink", "Travel")).toMatchObject({
    code: 2,
    body: { error: { next: expect.stringContaining("--yes") } },
  });
  expect(cli(remote, "computer", "view")).toMatchObject({
    code: 0,
    body: { type: "computer_view", computer: { name: "Travel", local: true } },
  });
  expect(cli(optedIn, "computer", "unlink", "Travel", "--yes")).toMatchObject({
    code: 0,
    body: { type: "computer_unlink", id: expect.any(String) },
  });
  expect(cli(remote, "status")).toMatchObject({
    code: 0,
    body: { type: "status", link: "unlinked" },
  });

  expect(cli(local, "computer", "unlink")).toMatchObject({
    code: 2,
    body: { error: { next: expect.stringContaining("--yes") } },
  });
  expect(cli(local, "computer", "unlink", "--yes")).toMatchObject({
    code: 0,
    body: { type: "computer_unlink", id: expect.any(String) },
  });
  expect(cli(local, "status")).toMatchObject({
    code: 0,
    body: { type: "status", link: "unlinked" },
  });
  expect(cli(local, "computer", "list")).toMatchObject({
    code: 0,
    body: { type: "computer_list", computers: [] },
  });
});
