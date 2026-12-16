import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { created } from "../../apps/server/test/personal-access-tokens.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { seedWorkspaces } from "../../apps/server/test/workspaces.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { cleanUp, coreRpc, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { compiledSigo, startSigoCapture } from "./host-daemon-fixture.ts";
import { readLocalEnvironmentId, startLocalEnvironment } from "./local-environment.ts";

const theme = process.env.SIGO_EXPLAINER_REQUEST_THEME === "dark" ? "dark" : "light";
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: theme });

const cliResult = z.object({ code: z.number(), stdout: z.string(), stderr: z.string() });

test("reviews exact Explainer Requests from a real agent terminal without taking focus", async ({
  page,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real herdr-core.");
  test.setTimeout(145_000);
  const root = mkdtempSync(join("/tmp", "sigo-agent-explainer-"));
  const core = await startCore(join(root, "core"), "explainer-requests");
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  let service: TestService | undefined;
  try {
    local = await startLocalEnvironment({
      root,
      coreSocket: core.socketPath,
      env: { SIGO_WEB_ASSETS: new URL("../../apps/web/dist", import.meta.url).pathname },
    });
    ({ service } = await startLocalService({
      webOrigin: local.origin,
      bindings: {
        SIGO_EXPLAINERS_ENABLED: "true",
        SIGO_PUBLIC_EXPLAINERS_ENABLED: "true",
        SIGO_PUBLIC_EXPLAINERS_ORIGIN: "https://pages.sigo.sh",
      },
    }));
    const db = await service.d1();
    const owner = await createTestAccount(db);
    const workspaceId = randomUUID();
    await seedWorkspaces(db, owner, [{ id: workspaceId, name: "Payments", key: "PAY" }]);
    const pat = await created(service, owner.sessionToken, {
      name: "Isolated native fixture",
      expiresInDays: 7,
    });
    const cliEnv = {
      ...local.env,
      SIGO_TOKEN: pat.token,
      SIGO_SERVICE_ORIGIN: service.origin.origin,
    };
    const call = (...args: string[]) => startSigoCapture(cliEnv, [...args, "--json"]).exit;
    const linked = await call("computer", "link");
    expect(linked.code, linked.output).toBe(0);

    const auth = {
      Authorization: `Bearer ${owner.sessionToken}`,
      "Content-Type": "application/json",
    };
    const commit = "a".repeat(40);
    const post = async (title: string, id?: string) => {
      const result = await service!.fetch("/v1/explainers", {
        method: "POST",
        headers: auth,
        body: JSON.stringify({
          id,
          title,
          html: `<h1>${title}</h1>`,
          sourceNote: "Architecture fixture.",
          origin: {
            repository: {
              root: "/private/repo",
              commit,
              sourceFiles: ["src/one.ts", "src/two.ts"],
            },
          },
        }),
      });
      expect(result.status).toBe(201);
      return z.object({ id: z.uuid(), version: z.number() }).parse(await result.json());
    };
    const own = await post("Ordinary CLI draft");
    const list = await call("explainer", "list");
    expect(list.code, list.output).toBe(0);
    expect(JSON.parse(list.stdout)).toMatchObject({ result: { items: [{ id: own.id }] } });
    const view = await call("explainer", "view", own.id);
    expect(view.code, view.output).toBe(0);
    expect(JSON.parse(view.stdout)).toMatchObject({ result: { title: "Ordinary CLI draft" } });
    const shared = await call("explainer", "share", own.id, "--workspace", workspaceId);
    expect(shared.code, shared.output).toBe(0);
    const publicReviewUrl = await call("explainer", "share", own.id, "--public");
    expect(publicReviewUrl.code, publicReviewUrl.output).toBe(0);
    expect(JSON.parse(publicReviewUrl.stdout)).toMatchObject({
      type: "explainer_public_review",
      explainer: { id: own.id, version: 1, review: true },
    });
    const deleted = await call("explainer", "delete", own.id, "--yes");
    expect(deleted.code, deleted.output).toBe(0);

    const first = await post("Architecture draft");
    await post("Current architecture", first.id);
    const comparison = await service.fetch(
      `/v1/explainers/${first.id}/versions/2/source-comparison`,
      {
        method: "PUT",
        headers: auth,
        body: JSON.stringify({
          baselineCommit: commit,
          branch: "main",
          comparedAt: Date.now() + 100,
          targetCommit: "b".repeat(40),
          total: 2,
          changes: [{ path: "src/one.ts", kind: "modified", newPath: null, added: 2, removed: 1 }],
        }),
      },
    );
    expect(comparison.status).toBe(200);
    const instruction = join(root, "instruction.json");
    const receipt = join(root, "receipt.json");
    const isolatedToken = join(root, "native-test-token");
    const terminalProbe = join(root, "terminal-probe.json");
    const script = join(root, "codex");
    writeFileSync(isolatedToken, pat.token, { mode: 0o600 });
    writeFileSync(
      script,
      `#!/usr/bin/env python3
import json, os, select, subprocess, sys, tty
from pathlib import Path
tty.setraw(sys.stdin.fileno())
os.write(1, b"\\x1b]7501;state=working:app=codex\\x1b\\\\")
os.write(1, b"Ready to read\\r\\n")
env = dict(os.environ)
env["SIGO_STATE_DIR"] = ${JSON.stringify(local.env["SIGO_STATE_DIR"] ?? "")}
env["SIGO_SERVICE_ORIGIN"] = ${JSON.stringify(service.origin.origin)}
env["SIGO_TOKEN"] = Path(${JSON.stringify(isolatedToken)}).read_text()
instruction = Path(${JSON.stringify(instruction)})
receipt = Path(${JSON.stringify(receipt)})
probe = Path(${JSON.stringify(terminalProbe)})
previous = None
keys = b""
while True:
    if select.select([sys.stdin], [], [], 0.05)[0]:
        keys += os.read(sys.stdin.fileno(), 4096)
    metrics = dict(grid=list(os.get_terminal_size(sys.stdin.fileno())), keys=keys.hex())
    if metrics != previous:
        temporary = probe.with_suffix(".tmp")
        temporary.write_text(json.dumps(metrics))
        temporary.rename(probe)
        previous = metrics
    if instruction.exists():
        argv = json.loads(instruction.read_text())
        instruction.unlink()
        run = subprocess.run([${JSON.stringify(compiledSigo())}, "explainer", *argv],
                             env=env, capture_output=True, text=True)
        temporary = receipt.with_suffix(".tmp")
        temporary.write_text(json.dumps(dict(code=run.returncode, stdout=run.stdout, stderr=run.stderr)))
        temporary.rename(receipt)
`,
      { mode: 0o700 },
    );
    const launch = await coreRpc(core.socketPath, "terminal.run", {
      argv: [script],
      cwd: root,
      no_parent: true,
    });
    const { address } = z.object({ address: z.string() }).parse(launch.result);
    await seedSinglePaneSpace(core.socketPath, address);
    await local.signIn(page);
    await signInAs(page, service, owner.sessionToken);
    const environmentId = await readLocalEnvironmentId(local.origin);
    const entry = new URL(`/computers/${environmentId}`, local.origin);
    entry.searchParams.set("service", service.origin.origin);
    await page.goto(entry.href);
    const input = page.getByRole("textbox", { name: "Terminal input" });
    await input.focus({ timeout: 15_000 });
    const probe = () =>
      z
        .object({ grid: z.tuple([z.number(), z.number()]), keys: z.string() })
        .parse(JSON.parse(readFileSync(terminalProbe, "utf8")));
    await input.fill("a");
    await expect.poll(() => probe().keys).toBe("61");
    const baselineGrid = probe().grid;
    const corner = page.locator('[data-slot="explainer-request-corner"]');

    async function inAgent(...args: string[]) {
      if (existsSync(receipt)) rmSync(receipt);
      writeFileSync(instruction, JSON.stringify(args));
      await expect.poll(() => existsSync(receipt)).toBe(true);
      return cliResult.parse(JSON.parse(readFileSync(receipt, "utf8")));
    }
    expect((await inAgent("list", "--json")).code).not.toBe(0);
    const agentTextRead = await inAgent("view", first.id);
    expect(agentTextRead.code, agentTextRead.stdout + agentTextRead.stderr).toBe(0);
    expect(agentTextRead.stdout).toContain("This Explainer was written by AI.");
    expect(agentTextRead.stdout).toContain(`Source commit: ${commit}`);
    expect(agentTextRead.stdout).toContain("Changed source files: 1");
    expect(agentTextRead.stdout).toContain(
      "Check the current code before relying on this Explainer.",
    );
    expect(agentTextRead.stdout).toContain("<h1>Current architecture</h1>");
    const agentRead = await inAgent("view", first.id, "--json");
    expect(agentRead.code, agentRead.stdout + agentRead.stderr).toBe(0);
    expect(JSON.parse(agentRead.stdout)).toMatchObject({
      result: {
        id: first.id,
        version: 2,
        provenance: {
          authorship: "ai",
          commit,
          changedFiles: 1,
          guidance: "Check the current code before relying on this Explainer.",
        },
      },
    });
    const receiptsResponse = await service.fetch(`/v1/explainers/${first.id}/read-receipts`, {
      headers: auth,
    });
    expect(receiptsResponse.status).toBe(200);
    expect(await receiptsResponse.json()).toMatchObject({
      items: [
        { id: first.id, version: 2, actor: { kind: "native", agent: "codex" } },
        { id: first.id, version: 2, actor: { kind: "native", agent: "codex" } },
      ],
    });

    const inbox = page.locator('[data-slot="sidebar-inbox"]');
    const inboxToggle = inbox.getByRole("button", { name: "Inbox", exact: true });
    const ensureInboxOpen = async () => {
      if ((await inboxToggle.getAttribute("aria-expanded")) === "false") await inboxToggle.click();
    };

    await expect(input).toBeFocused();
    const share = await inAgent("share", first.id, "--workspace", workspaceId, "--json");
    expect(share.code, share.stdout + share.stderr).toBe(6);
    await expect(
      corner.getByRole("heading", { name: "Codex wants to share this with Payments" }),
    ).toBeVisible();
    await expect(input).toBeFocused();
    expect(probe().grid).toEqual(baselineGrid);
    await input.fill("b");
    await expect.poll(() => probe().keys).toBe("6162");
    await ensureInboxOpen();
    await expect(inbox.getByText("Codex wants to share this with Payments")).toBeVisible();
    await recordDesignShot(page, {
      board: "DeskExplainerEntry",
      state: { view: "share-request" },
      theme,
    });
    await corner.getByRole("button", { name: "Share", exact: true }).click();
    await expect
      .poll(async () => {
        const response = await service!.fetch(`/v1/explainers/${first.id}/share`, {
          headers: auth,
        });
        return (await response.json()) as unknown;
      })
      .toMatchObject({ workspaceId });

    await input.focus({ timeout: 15_000 });
    const request = await inAgent("share", first.id, "--public", "--json");
    expect(request.code, request.stdout + request.stderr).toBe(6);
    await expect(
      corner.getByRole("heading", { name: "Codex wants to make v2 public" }),
    ).toBeVisible();
    await expect(input).toBeFocused();
    expect(probe().grid).toEqual(baselineGrid);
    await recordDesignShot(page, {
      board: "DeskExplainerEntry",
      state: { view: "public-request" },
      theme,
    });
    await ensureInboxOpen();
    await expect(inbox.getByText("Codex wants to make v2 public")).toBeVisible();
    await inbox.getByRole("button", { name: "Review…" }).click();
    const publicDialog = page.getByRole("dialog", { name: "Make this page public" });
    await expect(
      publicDialog.frameLocator('iframe[title="Public preview"]').getByText("Current architecture"),
    ).toBeVisible();
    await publicDialog.getByRole("button", { name: "Make v2 public" }).click();
    await expect(publicDialog).toHaveCount(0);
    await expect(corner).toHaveCount(0);

    await input.focus({ timeout: 15_000 });
    const deletion = await inAgent("delete", first.id, "--yes", "--json");
    expect(deletion.code, deletion.stdout + deletion.stderr).toBe(6);
    await expect(
      corner.getByRole("heading", { name: "Codex wants to delete this Explainer" }),
    ).toBeVisible();
    await expect(input).toBeFocused();
    expect(probe().grid).toEqual(baselineGrid);
    await ensureInboxOpen();
    await expect(inbox.getByText("Codex wants to delete this Explainer")).toBeVisible();
    await recordDesignShot(page, {
      board: "DeskExplainerEntry",
      state: { view: "delete-request" },
      theme,
    });
    await corner.getByRole("button", { name: "Delete", exact: true }).click();
    await expect
      .poll(
        async () =>
          (await service!.fetch(`/v1/explainers/${first.id}/versions/2`, { headers: auth })).status,
      )
      .toBe(404);
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => service?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
