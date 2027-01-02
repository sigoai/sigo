import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";
import { compiledSigo, runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

// Changes that an older version of the CLI queued and that were never sent (ADR-0090), from a replica that the Host
// daemon of contract v2 wrote.

test.use({ trace: "off", screenshot: "off", video: "off" });

const PTY = fileURLToPath(new URL("./cli-attach-pty.py", import.meta.url));

/** Runs the CLI as a person does: stderr is a terminal. With `--json`, stdout is not. */
function inTerminal(env: NodeJS.ProcessEnv, args: readonly string[]) {
  const child = spawn("python3", [PTY, compiledSigo(), ...args, "--json"], { env });
  const out = { stdout: "", stderr: "" };
  child.stdout.setEncoding("utf8").on("data", (text: string) => (out.stdout += text));
  child.stderr.setEncoding("utf8").on("data", (text: string) => (out.stderr += text));
  return new Promise<typeof out>((resolve) => child.on("close", () => resolve(out)));
}

function token(service: TestService, sessionToken: string) {
  return service
    .fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers: { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Unsent changes", expiresInDays: 30 }),
    })
    .then(async (issued) => createdPersonalAccessTokenSchema.parse(await issued.json()).token);
}

test("the CLI tells once what an update left unsent, shows it and discards it", async () => {
  test.setTimeout(60_000);
  const root = mkdtempSync("/tmp/sigo-cli-unsent-");
  const state = join(root, "state");
  const { service } = await startLocalService({ webOrigin: "https://web.example.test" });
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    const d1 = await service.d1();
    const mei = await createTestAccount(d1, { name: "Mei" });
    const leen = await createTestAccount(d1, { name: "Leen", email: "leen@example.test" });
    const created = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: { Authorization: `Bearer ${mei.sessionToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    const workspace = workspaceSchema.parse(await created.json());
    await addWorkspaceMember(d1, workspace.id, leen, { invitedBy: mei });
    const env = {
      ...process.env,
      HOME: root,
      HC_SOCKET: join(root, "unused-core.sock"),
      SIGO_CORE_SOCKETS: "[]",
      SIGO_STATE_DIR: state,
      SIGO_SERVICE_ORIGIN: service.origin.origin,
      SIGO_TOKEN: await token(service, mei.sessionToken),
      SIGO_WORKSPACE: "PAY",
    };
    const leenEnv = { ...env, SIGO_TOKEN: await token(service, leen.sessionToken) };

    // Without the daemon that keeps them, nobody claims that there are none.
    const stopped = runSigoCapture(env, ["workspace", "unsent"]);
    expect(stopped.code).not.toBe(0);
    expect(stopped.output).toContain("sigo daemon start");

    mkdirSync(state, { recursive: true, mode: 0o700 });
    const dump = readFileSync(
      new URL("./fixtures/workspace-replica-v2-daemon.sql", import.meta.url),
      "utf8",
    )
      .replaceAll("{service}", service.origin.origin)
      .replaceAll("{account}", mei.accountId)
      .replaceAll("{workspace}", workspace.id);
    {
      using db = new DatabaseSync(join(state, "workspace-replica.sqlite"));
      db.exec(dump);
    }
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;

    // A script neither sees the notice nor uses it up, and nobody else is told.
    const list = ["workspace", "list"];
    const script = runSigoCapture(env, list);
    expect(script.code, script.output).toBe(0);
    expect(script.output).not.toContain("paused changes need review");
    expect((await inTerminal(leenEnv, list)).stderr).toBe("");
    const first = await inTerminal(env, list);
    expect(first.stderr.trim()).toBe(
      "5 paused changes need review. Check them with sigo workspace unsent",
    );
    expect(JSON.parse(first.stdout)).toMatchObject({ type: "workspace_list" });
    expect((await inTerminal(env, list)).stderr).toBe("");

    const text = runSigoCapture(env, ["workspace", "unsent"]).stdout;
    expect(text).toContain(
      "  body:\n    Mei's comment from the tunnel.\n\n    It has **two** paragraphs, and \u4e2d\u6587.\n",
    );
    for (const line of [
      "Task comment in Payments (PAY)",
      "New Task in Payments (PAY)",
      "  title: Mei's Task from the tunnel",
      "Task edit in Payments (PAY)",
      "  priority: high",
      "New Project in Payments (PAY)",
      "New Document in Payments (PAY)",
    ])
      expect(text).toContain(line);

    const read = (who = env) =>
      JSON.parse(runSigoCapture(who, ["workspace", "unsent", "--json"]).stdout) as {
        changes: { mutationId: string; mutationType: string }[];
      };
    const { changes } = read();
    expect(changes.map(({ mutationType }) => mutationType)).toEqual([
      "tasks.comment",
      "tasks.create",
      "tasks.update",
      "projects.create",
      "documents.create",
    ]);
    expect(read(leenEnv).changes).toEqual([]);

    const discard = (...args: string[]) =>
      runSigoCapture(env, ["workspace", "unsent", "--discard", ...args, "--json"]);
    const [comment] = changes;
    expect(discard("nothing", "--yes").code).toBe(2);
    // It is for good, so it asks.
    expect(discard(comment!.mutationId).code).toBe(2);
    expect(read().changes).toHaveLength(5);
    expect(JSON.parse(discard(comment!.mutationId, "--yes").stdout)).toEqual({
      schemaVersion: 1,
      type: "workspace_unsent_discard",
      mutationIds: [comment!.mutationId],
    });
    expect(read().changes).toEqual(changes.slice(1));
    expect(discard("--yes").code).toBe(0);
    expect(runSigoCapture(env, ["workspace", "unsent"]).stdout).toBe("No unsent changes.\n");
  } finally {
    await daemon?.stop();
    await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
