import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { cleanUp, layoutRpc } from "./core-fixture.ts";
import {
  deviceId,
  isolatedCore,
  makeRepository,
  readCoreLayout,
  space,
  spaceRow,
  writeSpaces,
} from "./cross-computer-fixture.ts";
import {
  createDevice,
  environmentRequest,
  proveDevice,
  proveGrant,
  randomToken,
  type TestDevice,
} from "./environment-client.ts";
import { runDevices, runDevicesAsync } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";

const hc = process.env.SIGO_TEST_HC;

// F6b (SIGO-114): Create a Space and terminal on another computer. Layout intents are sent to that computer over Relay's end-to-end encrypted tunnel,
// executed only after its Access verifies this device is trusted; untrusted, pending-approval, and revoked devices are always rejected with no extra terminals in core.
// F6a (SIGO-112): Cross-computer read-only aggregation. Host daemon and the desktop main process use the same repository projection component, and layout reads over Relay go only to trusted devices;
// after signing into an Account on desktop, the renderer uses Web's Relay client (SIGO-167) to read other computers' directories, layouts (with repo projections), and Inbox under the Account.
// The sidebar groups by computer, and the "All computers" filter scopes Inbox, Spaces, and Cmd+K to a single computer.
// Expected values come from independent sources: the test creates git repos itself, runs terminals and reports agent state with hc, and writes core's layout document directly.
// Uses isolated real cores (temp HOME/XDG, explicit socket) and stops them on teardown.

test.describe("经中继读另一台电脑的布局", () => {
  let linked: LinkedEnvironment | undefined;
  let core: ReturnType<typeof isolatedCore> | undefined;
  let root: string | undefined;

  test.afterEach(async () => {
    await cleanUp(
      () => linked?.dispose(),
      () => core?.stop(),
    );
    if (root) rmSync(root, { recursive: true, force: true });
    linked = undefined;
    core = undefined;
    root = undefined;
  });

  test("受信设备拿到布局和仓库投影；未受信设备没有会话或证明不对时什么都拿不到", async ({
    browser,
  }) => {
    test.skip(!hc, "需要隔离测试用的 hc。");
    test.setTimeout(120_000);
    root = realpathSync(mkdtempSync("/tmp/sigo-cross-layout-"));
    core = isolatedCore(join(root, "core"), join(root, "core", "core.sock"));
    const repo = makeRepository(core, join(root, "core"), "beta");
    core.start();
    const terminal = core.run("beta-shell", repo, "/bin/sh");
    await writeSpaces(core.socket, [space("sp-beta", "beta", terminal)]);
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socket });
    const { target } = linked;

    // Trusted device: read directory after an Account-countersigned grant, then read that core's layout; reply includes the Space's repo projection.
    const trusted = await createDevice();
    const session = await linked.trust(trusted, { name: "MacBook Pro", kind: "computer" });
    const directory = await environmentRequest(
      target,
      "/api/terminals",
      await proveDevice(target, trusted, "directory", session),
      session,
    );
    expect(directory.status).toBe(200);
    const { cores } = directory.body as { cores: { coreId: string }[] };
    const coreId = cores[0]?.coreId;
    expect(coreId).toBeDefined();
    const readLayout = async (device: typeof trusted, token: string | null) =>
      environmentRequest(
        target,
        "/api/layout",
        { ...(await proveDevice(target, device, "layout-read", token)), coreId },
        token,
      );
    await expect(async () => {
      const layout = await readLayout(trusted, session);
      expect(layout.status).toBe(200);
      const body = layout.body as {
        value: { spaces: { name: string }[] };
        repositories?: Record<string, { branch: string | null; worktrees: unknown[] }>;
      };
      expect(body.value.spaces.map(({ name }) => name)).toEqual(["beta"]);
      expect(body.repositories?.["sp-beta"]?.branch).toBe("main");
      expect(body.repositories?.["sp-beta"]?.worktrees).toHaveLength(2);
    }).toPass({ timeout: 20_000 });

    // Untrusted device has no AccessSession: cannot even get a challenge; reading layout with a self-signed proof is rejected without layout or repo projection.
    const stranger = await createDevice();
    const challenged = await environmentRequest(target, "/api/challenge", {
      purpose: "layout-read",
    });
    expect(challenged.status).toBe(401);
    const refused = await environmentRequest(target, "/api/layout", {
      ...(await stranger.prove("layout-read", randomToken())),
      coreId,
    });
    expect(refused.status).toBe(401);
    expect(refused.body).toEqual({ error: "session_required" });

    // Borrowing a Trusted device's session and signing with its own key: proof mismatch, nothing returned either.
    const borrowed = await readLayout(stranger, session);
    expect(borrowed.status).toBe(403);
    expect(borrowed.body).toEqual({ error: "invalid_proof" });
  });
});

test.describe("经中继对另一台电脑新建 Space 和终端", () => {
  let linked: LinkedEnvironment | undefined;
  let core: ReturnType<typeof isolatedCore> | undefined;
  let root: string | undefined;

  test.afterEach(async () => {
    await cleanUp(
      () => linked?.dispose(),
      () => core?.stop(),
    );
    if (root) rmSync(root, { recursive: true, force: true });
    linked = undefined;
    core = undefined;
    root = undefined;
  });

  test("受信设备新建 Space 和终端成功；未受信、待批准、已撤销的设备被拒，core 上没有新终端", async ({
    browser,
  }) => {
    test.skip(!hc, "需要隔离测试用的 hc。");
    test.setTimeout(150_000);
    root = realpathSync(mkdtempSync("/tmp/sigo-cross-create-"));
    const coreRoot = join(root, "core");
    core = isolatedCore(coreRoot, join(coreRoot, "core.sock"));
    const repo = makeRepository(core, coreRoot, "beta");
    core.start();
    const first = core.run("beta-shell", repo, "/bin/sh");
    await writeSpaces(core.socket, [space("sp-beta", "beta", first)]);
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socket });
    const { target, env } = linked;

    // All requests go through environmentRequest: over Relay's end-to-end encrypted tunnel (Relay forwards ciphertext only), the same path as Web and desktop main.
    const trusted = await createDevice();
    const session = await linked.trust(trusted, { name: "MacBook Pro", kind: "computer" });
    const directory = await environmentRequest(
      target,
      "/api/terminals",
      await proveDevice(target, trusted, "directory", session),
      session,
    );
    expect(directory.status).toBe(200);
    const coreId = (directory.body as { cores: { coreId: string }[] }).cores[0]?.coreId;
    if (!coreId) throw new Error("Missing core.");

    const edit = async (
      device: TestDevice,
      token: string | null,
      intent: object,
      proof?: object,
    ) => {
      const { version } = await readCoreLayout(core!.socket);
      return environmentRequest(
        target,
        "/api/layout/edit",
        {
          ...(proof ?? (await proveDevice(target, device, "layout-edit", token))),
          coreId,
          version,
          intent,
        },
        token,
      );
    };
    const createSpace = (name: string) => ({
      kind: "create-terminal",
      id: crypto.randomUUID(),
      placement: { kind: "space", name },
      run: { kind: "shell" },
      worktree: null,
    });

    // Trusted device: create Space "gamma" (first pane is a new terminal in home dir), then open a new tab in beta's feat/x worktree.
    const created = await edit(trusted, session, createSpace("gamma"));
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const afterSpace = await readCoreLayout(core.socket);
    const gamma = afterSpace.value.spaces.find(({ name }) => name === "gamma");
    const gammaTerminal = gamma?.tabs[0]?.root.children[0]?.content?.terminal;
    expect(gammaTerminal).toMatch(/^t\d+$/);
    expect(core.terminals()).toContain(gammaTerminal);
    // A new Space has no repository: terminal opens in the Environment user's home directory (Host daemon's HOME).
    expect(core.get(gammaTerminal!).cwd).toBe(root);

    const worktree = join(coreRoot, "beta-feat");
    const tab = await edit(trusted, session, {
      kind: "create-terminal",
      id: crypto.randomUUID(),
      placement: { kind: "tab", spaceId: "sp-beta" },
      run: { kind: "command", command: "/bin/sh" },
      worktree,
      name: "remote-task",
    });
    expect(tab.status, JSON.stringify(tab.body)).toBe(200);
    const remoteTask = (await readCoreLayout(core.socket)).value.spaces
      .find(({ id }) => id === "sp-beta")
      ?.tabs.find(({ name }) => name === "remote-task")?.root.children[0]?.content?.terminal;
    expect(remoteTask).toMatch(/^t\d+$/);
    expect(core.get(remoteTask!).cwd).toBe(worktree);

    const terminals = core.terminals();
    const layout = await readCoreLayout(core.socket);
    const unchanged = async () => {
      expect(core!.terminals()).toEqual(terminals);
      expect((await readCoreLayout(core!.socket)).value).toEqual(layout.value);
    };

    // Untrusted device has no AccessSession: self-signed proof is also rejected.
    const stranger = await createDevice();
    const anonymous = await edit(
      stranger,
      null,
      createSpace("stranger"),
      await stranger.prove("layout-edit", randomToken()),
    );
    expect(anonymous.status).toBe(401);
    expect(anonymous.body).toEqual({ error: "session_required" });
    // Borrowing a Trusted device's session and signing with its own key: proof mismatch.
    const borrowed = await edit(stranger, session, createSpace("borrowed"));
    expect(borrowed.status).toBe(403);
    expect(borrowed.body).toEqual({ error: "invalid_proof" });
    await unchanged();

    // With "Require approval for new devices" on, an Account-countersigned grant yields only a pending session: cannot get challenges or create anything.
    expect(runDevices(env, "approval", "on").code).toBe(0);
    const waiting = await createDevice();
    const grant = await linked.site.service.fetch(
      `/v1/account/environments/${target.environmentId}/grant`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${linked.owner.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ key: waiting.key }),
      },
    );
    expect(grant.status).toBe(200);
    const pending = await environmentRequest(target, "/api/grant", {
      ...(await proveGrant(target, waiting)),
      grant: ((await grant.json()) as { grant: string }).grant,
      device: { name: "Waiting", kind: "computer" },
    });
    expect(pending.status).toBe(202);
    const pendingSession = pending.session ?? null;
    expect(pendingSession).toEqual(expect.any(String));
    const challenge = await environmentRequest(
      target,
      "/api/challenge",
      { purpose: "layout-edit" },
      pendingSession,
    );
    expect(challenge.status).toBe(401);
    const unapproved = await edit(
      waiting,
      pendingSession,
      createSpace("waiting"),
      await waiting.prove("layout-edit", randomToken()),
    );
    expect(unapproved.status).toBe(401);
    await unchanged();

    // Revoke the Trusted device on that computer: its existing session is invalidated and subsequent creates are rejected.
    expect((await runDevicesAsync(env, "revoke", deviceId(env, "MacBook Pro"))).code).toBe(0);
    const revoked = await edit(
      trusted,
      session,
      createSpace("revoked"),
      await trusted.prove("layout-edit", randomToken()),
    );
    expect(revoked.status).toBe(401);
    await unchanged();
  });
});

test.describe("Web repository projection through the Host daemon", () => {
  let linked: LinkedEnvironment | undefined;
  let core: ReturnType<typeof isolatedCore> | undefined;
  let root: string | undefined;

  test.afterEach(async () => {
    await cleanUp(
      () => linked?.dispose(),
      () => core?.stop(),
    );
    if (root) rmSync(root, { recursive: true, force: true });
    linked = undefined;
    core = undefined;
    root = undefined;
  });

  test("Web：Space 行显示分支和 ↓N，新建终端可以选 worktree", async ({ page, browser }) => {
    test.skip(!hc, "需要隔离测试用的 hc。");
    test.setTimeout(150_000);
    root = realpathSync(mkdtempSync("/tmp/sigo-cross-web-"));
    const coreRoot = join(root, "core");
    core = isolatedCore(coreRoot, join(coreRoot, "core.sock"));
    const repo = makeRepository(core, coreRoot, "beta");
    // Upstream has one extra commit already fetched: 1 behind.
    const other = join(coreRoot, "beta-other");
    core.git(coreRoot, "clone", "-q", join(coreRoot, "beta.git"), other);
    core.git(other, "commit", "-q", "--allow-empty", "-m", "upstream");
    core.git(other, "push", "-q", "origin", "main");
    core.git(repo, "fetch", "-q", "origin");
    core.start();
    const first = core.run("beta-shell", repo, "/bin/sh");
    const second = core.run("beta-two", repo, "/bin/sh");
    await writeSpaces(core.socket, [
      space("sp-beta", "beta", first),
      space("sp-beta-two", "beta-two", second),
    ]);
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socket });
    await linked.signIn(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(linked.remoteHref);
    await linked.confirmDevices(page);
    const evidence = process.env.SIGO_EVIDENCE_DIR ?? root;

    // Both Spaces sit in the main checkout: each shows branch and ↓N; worktrees on disk without a Space no longer render child rows (SIGO-198).
    const spaces = page.locator('[data-slot="sidebar-spaces"]');
    const current = spaceRow(spaces, "beta").first();
    await expect(current.locator('[data-slot="space-branch"]')).toHaveText("main", {
      timeout: 30_000,
    });
    await expect(current.locator('[data-slot="space-behind"]')).toHaveText("↓1");
    await expect(spaces.locator('[data-slot="worktree-row"]')).toHaveCount(0);
    const two = spaceRow(spaces, "beta-two");
    await expect(two.locator('[data-slot="space-branch"]')).toHaveText("main");
    await expect(two.locator('[data-slot="space-behind"]')).toHaveText("↓1");
    // Web opens one computer per page: no "Filter by computer" control.
    await expect(page.getByRole("button", { name: "Filter by computer" })).toHaveCount(0);
    // Decision 0063: no bottom status bar; online status is shown in the sidebar computer header and worktree/branch in the pane header.
    await expect(page.getByRole("contentinfo", { name: "Status bar" })).toHaveCount(0);
    await expect(
      spaces.locator('[data-slot="computer-spaces"] [data-slot="status-dot"]').first(),
    ).toHaveAttribute("title", "Online");
    await expect(page.locator('[data-slot="pane-card"]').first()).toContainText("beta · main");
    await page.screenshot({ path: join(evidence, "web-space-repository.png") });

    // New terminal: open a shell in beta's worktree feat/x and verify cwd in core.
    await page.getByRole("button", { name: "New terminal" }).click();
    const dialog = page.getByRole("dialog", { name: "New terminal" });
    await dialog.getByRole("button", { name: "Where" }).click();
    await page
      .getByRole("menuitemradio", { name: /beta-feat/ })
      .first()
      .click();
    await expect(dialog.getByRole("button", { name: "Where" })).toContainText("feat/x");
    await dialog.getByRole("radio", { name: /shell/ }).click();
    await dialog.getByLabel("Task name").fill("wt-task");
    await dialog.getByRole("button", { name: /Create/ }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole("tablist", { name: "beta tabs" }).getByRole("tab", { name: "wt-task" }),
    ).toHaveAttribute("aria-selected", "true", { timeout: 20_000 });
    // Focus moves to the new terminal: its pane header reflects worktree beta-feat on feat/x.
    await expect(page.locator('[data-slot="pane-card"][data-focused="true"]')).toContainText(
      "beta-feat · feat/x",
      { timeout: 20_000 },
    );
    const layout = (await layoutRpc(core.socket, "doc.get")).result as {
      value: {
        spaces: {
          id: string;
          tabs: { name: string; root: { children: { content: { terminal: string } }[] } }[];
        }[];
      };
    };
    const tab = layout.value.spaces
      .find(({ id }) => id === "sp-beta")
      ?.tabs.find(({ name }) => name === "wt-task");
    const address = tab?.root.children[0]?.content.terminal;
    expect(address).toMatch(/^t\d+$/);
    const facts = JSON.parse(
      execFileSync(hc!, ["get", address!, "--json"], {
        env: { PATH: process.env.PATH ?? "", HOME: coreRoot, HC_SOCKET: core.socket },
        encoding: "utf8",
      }),
    ) as { cwd: string };
    expect(facts.cwd).toBe(join(coreRoot, "beta-feat"));
    await page.screenshot({ path: join(evidence, "web-new-terminal-worktree.png") });
  });
});
