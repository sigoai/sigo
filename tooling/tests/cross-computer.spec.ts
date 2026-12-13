import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { installChannelGate, type ChannelGate } from "./channel-gate.ts";
import {
  captureScreen,
  cleanUp,
  evidenceDir,
  layoutRpc,
  readProbe,
  stopCoreAndWait,
} from "./core-fixture.ts";
import { launchDesktop, signInDesktop } from "./desktop-fixture.ts";
import { nativeKey } from "./desktop-keyboard.ts";
import {
  createDevice,
  environmentRequest,
  proveDevice,
  proveGrant,
  randomToken,
  type TestDevice,
} from "./environment-client.ts";
import { runHostDaemon, runDevices, runDevicesAsync, runLogin } from "./host-daemon-fixture.ts";
import { kitten, kittyProbe, magentaArea, magentaPng } from "./kitty-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { captureWorkbench, classifyWorkbench } from "./space-switch-frames.ts";
import { referenceFrame } from "./space-switch-timing.ts";

// F6b (SIGO-114): Create a Space and terminal on another computer. Layout intents are sent to that computer over Relay's end-to-end encrypted tunnel,
// executed only after its Access verifies this device is trusted; untrusted, pending-approval, and revoked devices are always rejected with no extra terminals in core.
// F6a (SIGO-112): Cross-computer read-only aggregation. Host daemon and the desktop main process use the same repository projection component, and layout reads over Relay go only to trusted devices;
// after signing into an Account on desktop, the renderer uses Web's Relay client (SIGO-167) to read other computers' directories, layouts (with repo projections), and Inbox under the Account.
// The sidebar groups by computer, and the "All computers" filter scopes Inbox, Spaces, and Cmd+K to a single computer.
// Expected values come from independent sources: the test creates git repos itself, runs terminals and reports agent state with hc, and writes core's layout document directly.
// Uses isolated real cores (temp HOME/XDG, explicit socket) and stops them on teardown.

const hc = process.env.SIGO_TEST_HC;
const probeScript = fileURLToPath(
  new URL("../../docs/prototypes/dual-viewer/probe.py", import.meta.url),
);

/** Isolated core: temporary HOME/XDG and explicit socket; `run` starts a background terminal and returns its address. */
function isolatedCore(root: string, socket: string) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: root,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
    HC_SOCKET: socket,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const exec = (command: string, args: string[], cwd = root) =>
    execFileSync(command, args, { env, cwd, encoding: "utf8", timeout: 15_000, stdio: "pipe" });
  let started = false;
  return {
    socket,
    git: (cwd: string, ...args: string[]) => exec("git", args, cwd),
    start() {
      exec(hc!, ["server", "start"]);
      started = true;
    },
    /** Addresses of all terminals on core (including finished). */
    terminals() {
      const listed = JSON.parse(exec(hc!, ["ls", "--all", "--json"])) as {
        terminals: { address: string }[];
      };
      return listed.terminals.map(({ address }) => address).sort();
    },
    get(address: string) {
      return JSON.parse(exec(hc!, ["get", address, "--json"])) as { cwd: string };
    },
    run(name: string, cwd: string, ...argv: string[]) {
      const reply = exec(hc!, [
        "run",
        "--bg",
        "--no-parent",
        "--no-notify",
        "--json",
        "--name",
        name,
        "--cwd",
        cwd,
        "--",
        ...argv,
      ]);
      return (JSON.parse(reply) as { address: string }).address;
    },
    async stop() {
      if (!started) return;
      started = false;
      await stopCoreAndWait((...args) => exec(hc!, args));
    },
  };
}

/** An agent terminal reporting "Needs you": emits OSC 7501 blocked, then stays open. */
function blockedAgent() {
  return [
    "/bin/sh",
    "-c",
    "printf '\\033]7501;state=blocked:kind=question\\033\\\\'; exec sleep 600",
  ];
}

function space(id: string, name: string, terminal: string, second?: string) {
  return {
    id,
    name,
    folder: "",
    tabs: [
      {
        id: `tb-${id}`,
        // Since the DeskShell alignment (f61cb3e8) the tab bar shows the Space breadcrumb only with the sidebar collapsed:
        // name each Space's tab apart so the tab bar alone still tells two Spaces' frames apart.
        name: `Main ${name}`,
        root: {
          type: "row",
          id: `tb-${id}`,
          children: [
            { id: `p-${id}`, type: "block", content: { terminal } },
            ...(second ? [{ id: `side-${id}`, type: "block", content: { terminal: second } }] : []),
          ],
        },
      },
    ],
  };
}

async function writeSpaces(socket: string, spaces: object[]) {
  const current = await layoutRpc(socket, "doc.get");
  const { version } = current.result as { version: number };
  const reply = await layoutRpc(socket, "doc.set", { version, value: { spaces } });
  expect(reply.result).toEqual({ version: version + 1 });
}

/** A repository with an upstream: main worktree on main, plus one additional worktree. */
function makeRepository(core: ReturnType<typeof isolatedCore>, root: string, name: string) {
  const origin = join(root, `${name}.git`);
  const repo = join(root, name);
  core.git(root, "init", "-q", "--bare", "-b", "main", origin);
  core.git(root, "clone", "-q", origin, repo);
  core.git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  core.git(repo, "push", "-q", "-u", "origin", "main");
  core.git(repo, "worktree", "add", "-q", "-b", "feat/x", join(root, `${name}-feat`));
  return repo;
}

/** Desktop root path opens the local computer's own Environment workbench `/computers/<local-env-id>`; returns that path. */
async function localWorkbench(window: Page) {
  await expect(window).toHaveURL(/\/computers\/[0-9a-f-]{36}(\?|$)/, { timeout: 20_000 });
  return new URL(window.url()).pathname;
}

/** Main area switched to another computer under the Account: same URL structure, but a non-local Environment id. */
function isOtherComputer(url: URL, localPath: string) {
  return /^\/computers\/[0-9a-f-]{36}$/.test(url.pathname) && url.pathname !== localPath;
}

const spaceRow = (scope: Locator, name: string) =>
  scope.locator('[data-slot="space-row"]').filter({ hasText: name });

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

type LayoutSnapshot = {
  value: {
    spaces: {
      id: string;
      name: string;
      tabs: { name: string; root: { children: { content?: { terminal: string } }[] } }[];
    }[];
  };
};

async function readCoreLayout(socket: string) {
  return (await layoutRpc(socket, "doc.get")).result as LayoutSnapshot & { version: number };
}

/** Short device id in the `sigo devices` list for a device name. */
function deviceId(env: NodeJS.ProcessEnv, name: string) {
  const listed = runDevices(env).output;
  const match = new RegExp(`^\\s*([0-9a-f]{12})\\s+${name}\\s`, "m").exec(listed);
  if (!match?.[1]) throw new Error(listed);
  return match[1];
}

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

test.describe("桌面汇总账号下的电脑", () => {
  let site: AccountSite | undefined;
  let root: string | undefined;
  let app: ElectronApplication | undefined;
  let hostDaemon: ReturnType<typeof runHostDaemon> | undefined;
  let browserLocal: LocalEnvironment | undefined;
  const cores: ReturnType<typeof isolatedCore>[] = [];

  test.afterEach(async () => {
    // Attempt every stop and preserve the state directory if any exit cannot be confirmed (SIGO-381).
    await cleanUp(
      () => app?.close(),
      () => browserLocal?.dispose(),
      () => hostDaemon?.stop(),
      () => site?.dispose(),
      ...cores.splice(0).map((core) => () => core.stop()),
    );
    if (root) rmSync(root, { recursive: true, force: true });
    app = undefined;
    browserLocal = undefined;
    hostDaemon = undefined;
    site = undefined;
    root = undefined;
  });

  const group = (sidebar: Locator, index: number) =>
    sidebar.locator('[data-slot="computer-spaces"]').nth(index);

  /**
   * Two computers linked to the same GitHub Account: local (desktop) core with an agent needing you in Space "alpha";
   * another computer with a separate state dir and core, repo beta in Space "beta" with an agent, running Host daemon after `sigo login` to the same Account.
   * When `approval` is set, that computer turns on "Require approval for new devices" first.
   */
  async function twoComputers(
    page: Page,
    options: { approval?: boolean; probes?: boolean; tabHistory?: boolean; shell?: boolean } = {},
  ) {
    root = realpathSync(mkdtempSync("/tmp/sigo-cross-desktop-"));
    const evidence = process.env.SIGO_EVIDENCE_DIR ?? root;

    const localRoot = join(root, "local");
    mkdirSync(join(localRoot, "herdr-core"), { recursive: true, mode: 0o700 });
    const local = isolatedCore(
      join(localRoot, "core"),
      join(localRoot, "herdr-core", "default.sock"),
    );
    cores.push(local);
    local.start();
    const agent = (base: string, index: number) =>
      options.probes
        ? [
            "/bin/sh",
            "-c",
            "printf '\\033]7501;state=blocked:kind=question\\033\\\\'; exec python3 -u \"$@\"",
            "probe",
            probeScript,
            join(base, index % 2 === 0 ? "scene.sock" : "scene-side.sock"),
            "scene",
            String(index),
          ]
        : blockedAgent();
    const alphaAgent = local.run("alpha-agent", localRoot, ...agent(localRoot, 0));
    const side = options.probes
      ? local.run("alpha-side", localRoot, ...agent(localRoot, 1))
      : undefined;
    const alpha = space("sp-alpha", "alpha", alphaAgent, side);
    if (options.tabHistory && side) {
      alpha.tabs.push({ ...space("alpha-second", "alpha", side).tabs[0]!, name: "第二标签" });
    }
    await writeSpaces(local.socket, [
      alpha,
      ...(options.tabHistory ? [space("sp-other", "other", alphaAgent)] : []),
    ]);

    const remoteRoot = join(root, "remote");
    const remoteCore = isolatedCore(
      join(remoteRoot, "core"),
      join(remoteRoot, "core", "core.sock"),
    );
    cores.push(remoteCore);
    const repo = makeRepository(remoteCore, join(remoteRoot, "core"), "beta");
    remoteCore.start();
    const betaAgent = remoteCore.run("beta-agent", repo, ...agent(remoteRoot, 4));
    await writeSpaces(remoteCore.socket, [
      space(
        "sp-beta",
        "beta",
        // `shell`: Space beta holds one plain shell instead of the agent (SIGO-353 types programs into it).
        options.shell ? remoteCore.run("beta-shell", repo, "env", "PS1=$ ", "/bin/sh") : betaAgent,
        options.probes ? remoteCore.run("beta-side", repo, ...agent(remoteRoot, 5)) : undefined,
      ),
    ]);

    const github = fakeGitHub();
    site = await startAccountSite({ github });
    const { service } = site;
    await routeGitHub(page, github);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: remoteRoot,
      SIGO_STATE_DIR: join(remoteRoot, "state"),
      SIGO_SERVICE_ORIGIN: service.origin.origin,
      HC_SOCKET: remoteCore.socket,
      SIGO_CORE_SOCKETS: "[]",
      SIGO_PORT: "0",
    };
    delete env.SIGO_RELAY_ORIGIN;
    const login = runLogin(env);
    await page.goto((await login.verification).href);
    await page.getByRole("button", { name: "Continue with GitHub" }).click();
    await page.getByRole("button", { name: "Confirm sign-in" }).click();
    const linked = await login.exit;
    expect(linked.code, linked.output).toBe(0);
    // Both computers run on the same test host with the same hostname: rename the remote one in the Account so group headers and filters distinguish them.
    await (
      await site.service.d1()
    )
      .prepare("UPDATE environment_links SET name = 'vps-tokyo'")
      .run();
    if (options.approval) expect(runDevices(env, "approval", "on").code).toBe(0);
    hostDaemon = runHostDaemon(env);
    await hostDaemon.origin;
    return {
      localRoot,
      local,
      remote: { core: remoteCore, root: remoteRoot, repo, env },
      service,
      github,
      evidence,
    };
  }

  async function openBrowser(page: Page, localRoot: string, coreSocket: string, service: URL) {
    browserLocal = await startLocalEnvironment({
      root: localRoot,
      coreSocket,
      env: { SIGO_SERVICE_ORIGIN: service.origin },
    });
    await browserLocal.signIn(page);
    const url = new URL(browserLocal.href);
    url.searchParams.set("service", service.origin);
    await page.goto(url.href);
    await page.getByRole("link", { name: /Account and devices/ }).click();
    await page.getByRole("button", { name: "Continue with GitHub" }).click();
    await expect(page.getByRole("heading", { name: "Account and devices" })).toBeVisible({
      timeout: 20_000,
    });
    await page.goto(url.href);
  }

  /**
   * Hold the remote computer's data channel (relay tunnel material) until the page actually opens it.
   * Once released, frames arrive over the real Relay from the isolated PTY.
   * A remote computer's workbench area mounts on first open (ADR-0028 persistent mount), so the first click always waits for the first screen.
   */
  async function holdRemoteLink(gate: ChannelGate) {
    await gate.link.hold();
    return {
      wait: () => expect.poll(gate.link.held).toBeGreaterThan(0),
      release: () => gate.link.release(),
    };
  }

  /** Status of one terminal in the remote computer mount policy (test-build hook `sigoRemoteMounts`). */
  function remoteMounts(page: Page, environmentId: string, address: string) {
    return page.evaluate(
      ({ environmentId, address }) => {
        const hooks = Reflect.get(window, "sigoRemoteMounts") as
          | Record<string, () => { mounted: string[]; ready: string[] }>
          | undefined;
        const state = hooks?.[environmentId]?.();
        const has = (keys: string[] | undefined) =>
          !!keys?.some((key) => key.endsWith("\u0000" + address));
        return { mounted: has(state?.mounted), ready: has(state?.ready) };
      },
      { environmentId, address },
    );
  }

  for (const entry of ["Web Inbox", "桌面 Inbox", "Web Spaces", "Web 命令面板"]) {
    const desktop = entry === "桌面 Inbox";
    test(`${entry} 第一次打开另一台电脑时保留旧画面，第一屏到了同帧切过去并交付首键${desktop ? " @desktop" : ""}`, async ({
      page,
    }, info) => {
      test.skip(
        !hc || (desktop && process.env.SIGO_TEST_DESKTOP !== "1"),
        "需要隔离 core；桌面需要 Electron",
      );
      test.setTimeout(120_000);
      const { local, localRoot, remote, service, github } = await twoComputers(page, {
        probes: true,
      });
      let window = page;
      let channel: ChannelGate;
      if (desktop) {
        app = await launchDesktop(localRoot, service.origin);
        window = await app.firstWindow();
        channel = await installChannelGate(window);
        await signInDesktop(app, window, service, github);
        await window.goto(new URL("/", window.url()).href);
      } else {
        channel = await installChannelGate(page);
        await openBrowser(page, localRoot, local.socket, service.origin);
      }
      const target =
        entry === "Web Spaces"
          ? spaceRow(window.locator('[data-slot="sidebar-spaces"]'), "beta")
          : window.locator('[data-slot="inbox-row"]').filter({ hasText: "beta-agent" });
      await expect(target).toBeVisible({ timeout: 30_000 });
      const title = window.getByRole("region", { name: "Tab bar" }).getByRole("tablist");
      await expect(title).toHaveAttribute("aria-label", "alpha tabs");
      const area = await window.locator(".terminal-viewport:visible").first().boundingBox();
      const sideArea = await window
        .getByRole("region", { name: "Terminal screen" })
        .nth(1)
        .boundingBox();
      const heading = await title.boundingBox();
      if (!area || !sideArea || !heading) throw new Error("缺少源窗格和标题");
      const localSocket = join(localRoot, "scene.sock");
      const targetSocket = join(remote.root, "scene.sock");
      const listed = runDevices(remote.env);
      for (const [, id] of listed.output.matchAll(
        /^\s*([0-9a-f]{12})\s.*New device, unconfirmed$/gm,
      )) {
        if (id) expect((await runDevicesAsync(remote.env, "confirm", id)).code).toBe(0);
      }
      const initial = await readProbe(targetSocket);
      const before = await referenceFrame(window);
      const gate = await holdRemoteLink(channel);
      const paletteEntry = entry === "Web 命令面板";
      if (paletteEntry) {
        // Web has no keybinding for the command palette (the browser owns Cmd+K), so open it via the tab bar button.
        await window.getByRole("button", { name: "Jump to terminal or Space" }).click();
        const palette = window.getByRole("dialog", { name: "Command palette" });
        await palette.getByRole("combobox").fill("beta");
        // Move keyboard selection to the "beta" Space row (terminal and action rows also match "beta", and their order is outside this test's scope).
        const selected = palette.locator('[aria-selected="true"]');
        await expect(palette.locator(`[data-value$='"sp-beta"]']`)).toHaveCount(1);
        for (let step = 0; step < 20; step += 1) {
          if (/^\["space",.*"sp-beta"\]$/.test((await selected.getAttribute("data-value")) ?? ""))
            break;
          await window.keyboard.press("ArrowDown");
        }
        await expect(selected).toHaveAttribute("data-value", /^\["space",.*"sp-beta"\]$/);
      }
      const triggerEvent = paletteEntry ? "keydown" : "click";
      await window.evaluate((triggerEvent) => {
        document.addEventListener(
          triggerEvent,
          () => {
            document.documentElement.dataset.inboxClick = String(
              performance.timeOrigin + performance.now(),
            );
            requestAnimationFrame(() => {
              document.documentElement.dataset.inboxFeedback = document.body.innerText.includes(
                "Opening",
              )
                ? String(performance.timeOrigin + performance.now())
                : "缺失";
            });
          },
          { capture: true, once: true },
        );
      }, triggerEvent);
      const oldInput = window.getByRole("textbox", { name: "Terminal input" }).first();
      if (!paletteEntry)
        await oldInput.evaluate((el) => {
          el.dispatchEvent(new CompositionEvent("compositionstart", { data: "" }));
          el.dispatchEvent(new CompositionEvent("compositionupdate", { data: "旧" }));
          document.addEventListener(
            "click",
            () => {
              const data = new DataTransfer();
              data.setData("text/plain", "old");
              el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: data }));
              el.dispatchEvent(
                new CompositionEvent("compositionend", { bubbles: true, data: "旧" }),
              );
            },
            { once: true },
          );
        });
      const beforeAction = paletteEntry ? undefined : await captureWorkbench(window);
      if (paletteEntry) await window.keyboard.press("Enter");
      else await target.click();
      await expect(window.getByText(/Opening/).first()).toBeVisible();
      await expect(title).toHaveAttribute("aria-label", "alpha tabs");
      await gate.wait();
      const stop = beforeAction ?? (await captureWorkbench(window));
      expect((await readProbe(targetSocket)).grid).toEqual(initial.grid);
      await window.keyboard.press("x");
      expect((await readProbe(localSocket)).keys).toBe("");
      expect((await readProbe(targetSocket)).keys).toBe("");
      await gate.release();
      await expect(title).toHaveAttribute("aria-label", "beta tabs", { timeout: 20_000 });
      await expect(window.getByRole("textbox", { name: "Terminal input" }).first()).toBeFocused();
      await window.keyboard.press("y");
      await expect.poll(async () => (await readProbe(targetSocket)).keys).toBe("79");
      const firstKey = (await readProbe(targetSocket)).firstKeyAt;
      expect(firstKey).toBeDefined();
      expect((await readProbe(localSocket)).keys).toBe("");
      expect((await readProbe(targetSocket)).grid).not.toEqual(initial.grid);
      const final = await referenceFrame(window);
      const frames = await stop();
      const classify = classifyWorkbench(
        before,
        final,
        {
          标题: heading,
          副窗格色标: {
            ...sideArea,
            width: Math.min(180, sideArea.width),
            height: Math.min(110, sideArea.height),
          },
          色标: { ...area, width: Math.min(180, area.width), height: Math.min(110, area.height) },
        },
        [],
      );
      const samples = frames.map(({ png, time }, i) => {
        writeFileSync(info.outputPath(`frame-${i}.png`), png);
        return { at: time * 1000, regions: classify(png) };
      });
      const times = await window.locator("html").evaluate((el) => ({
        click: Number(el.dataset.inboxClick),
        feedback: Number(el.dataset.inboxFeedback),
      }));
      const ready = samples.find((frame) => frame.regions["色标"] === "目标");
      writeFileSync(
        info.outputPath("timings.json"),
        JSON.stringify(
          {
            ...times,
            ready: ready?.at,
            firstKey,
            samples,
            initial,
            final: await readProbe(targetSocket),
          },
          null,
          2,
        ),
      );
      expect(Number.isFinite(times.feedback)).toBe(true);
      expect(ready).toBeDefined();
      for (const sample of samples) {
        expect(Object.values(sample.regions)).not.toContain("缺失");
        expect(sample.regions["色标"]).toBe(sample.regions["标题"]);
        expect(sample.regions["副窗格色标"]).toBe(sample.regions["标题"]);
      }
      await window.locator('[data-slot="inbox-row"]').filter({ hasText: "alpha-agent" }).click();
      await expect(title).toHaveAttribute("aria-label", "alpha tabs");
      await expect(window.getByRole("textbox", { name: "Terminal input" }).first()).toBeFocused();
      await window.keyboard.press("z");
      await expect.poll(async () => (await readProbe(localSocket)).keys).toBe("7a");
    });
  }

  test("Space 返回实际发布的第二个标签，跨电脑历史复用保留槽并恢复同一真实 PTY", async ({
    page,
  }) => {
    test.skip(!hc, "需要隔离 core");
    test.setTimeout(90_000);
    const { local, localRoot, service } = await twoComputers(page, {
      probes: true,
      tabHistory: true,
    });
    await openBrowser(page, localRoot, local.socket, service.origin);
    const active = page.locator('[data-scene-role="active"]');
    const rows = page.locator('[data-slot="sidebar-spaces"]');
    const settled = async (tab: string) => {
      await expect(active.getByRole("tab", { name: tab })).toHaveAttribute("aria-selected", "true");
      await expect(page.locator("[data-scene-handoff], [data-scene-sizing]")).toHaveCount(0);
    };
    await active.getByRole("tab", { name: "第二标签" }).click();
    await settled("第二标签");
    await spaceRow(rows, "other").click();
    await settled("Main");
    await spaceRow(rows, "alpha").click();
    await settled("第二标签");
    // ADR-0028: URL updates after the screen paints.
    await expect.poll(() => page.evaluate(() => history.state.tabId)).toBe("tb-alpha-second");
    const slot = await active.elementHandle();
    if (!slot) throw new Error("缺少来源电脑的槽");
    // ADR-0049: only the shown Tab has DOM, so the terminal's identity is the runtime's mounted session, not a viewport element.
    const runtimeTerminal = () =>
      page.evaluate(() => {
        const runtime = Reflect.get(window, "sigoTerminalRuntime") as
          | {
              mounted(): string[];
              tabGrid(tab: string): { cols: number; rows: number } | undefined;
            }
          | undefined;
        return { mounted: runtime?.mounted() ?? [], grid: runtime?.tabGrid("tb-alpha-second") };
      });
    await expect.poll(async () => (await runtimeTerminal()).grid).toBeDefined();
    const source = await runtimeTerminal();
    await spaceRow(rows, "beta").click();
    await expect(active.getByRole("tablist", { name: "beta tabs" })).toBeVisible();
    await settled("Main");
    await expect(page).toHaveURL(/space=sp-beta/);
    // Source computer's slot stays mounted in the background (ADR-0028) without unmounting.
    expect(
      await slot.evaluate(
        (el) => el.isConnected && el.getAttribute("data-scene-role") === "hidden",
      ),
    ).toBe(true);
    // The source terminal stays mounted by the runtime while its computer is in the background.
    expect((await runtimeTerminal()).grid).toEqual(source.grid);
    expect((await runtimeTerminal()).mounted).toEqual(expect.arrayContaining(source.mounted));
    const before = await page.evaluate(() => history.length);
    await page.goBack();
    await settled("第二标签");
    await expect(active.locator(".terminal-viewport")).toBeVisible();
    expect(await runtimeTerminal()).toMatchObject({ grid: source.grid });
    expect((await runtimeTerminal()).mounted).toEqual(expect.arrayContaining(source.mounted));
    await expect
      .poll(() => page.evaluate(() => [history.length, history.state.tabId]))
      .toEqual([before, "tb-alpha-second"]);
    await page.keyboard.press("u");
    await expect
      .poll(async () => (await readProbe(join(localRoot, "scene-side.sock"))).keys)
      .toBe("75");
    expect((await readProbe(join(localRoot, "scene.sock"))).keys).toBe("");
  });

  test("the source Peek cannot reacquire input while the destination waits for its first screen", async ({
    page,
  }) => {
    test.skip(!hc, "Requires two isolated real cores");
    test.setTimeout(90_000);
    const { local, localRoot, service } = await twoComputers(page, { probes: true });
    const probeSocket = join(localRoot, "peek.sock");
    local.run(
      "alpha-peek",
      localRoot,
      "/bin/sh",
      "-c",
      "printf '\\033]7501;state=working\\033\\\\'; exec python3 -u \"$@\"",
      "probe",
      probeScript,
      probeSocket,
    );
    const channel = await installChannelGate(page);
    await openBrowser(page, localRoot, local.socket, service.origin);
    const row = (name: string) => page.getByRole("link", { name: new RegExp(name) });
    await expect.poll(() => existsSync(probeSocket)).toBe(true);
    await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.getByPlaceholder("Search or run a command").fill("alpha-peek");
    await palette.getByRole("option", { name: /^alpha-peek/ }).click();
    const peek = page.getByRole("dialog", { name: "alpha-peek peek" });
    const region = peek.getByRole("region", { name: "Terminal screen" });
    await expect(peek.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    const box = await region.boundingBox();
    if (!box) throw new Error("Missing source Peek screen");
    const before = await readProbe(probeSocket);
    const gate = await holdRemoteLink(channel);
    try {
      await row("beta-agent").click();
      await gate.wait();
      await expect(page.getByText("Opening…").first()).toBeVisible();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.keyboard.press("x");
    } finally {
      await gate.release();
    }
    await expect(page.getByRole("tablist", { name: "beta tabs" })).toBeVisible();
    expect(await readProbe(probeSocket)).toEqual(before);
  });

  test("leaving a pending legacy terminal history entry cancels its scene before publication", async ({
    page,
  }) => {
    test.skip(!hc, "Requires two isolated real cores");
    test.setTimeout(90_000);
    const { local, localRoot, service } = await twoComputers(page, { probes: true });
    const channel = await installChannelGate(page);
    await openBrowser(page, localRoot, local.socket, service.origin);
    const href = await page.getByRole("link", { name: /beta-agent/ }).getAttribute("href");
    if (!href) throw new Error("Missing share link");
    const source = page.url();
    const bookmark = new URL(href, source);
    bookmark.searchParams.set("service", service.origin.origin);
    // A legacy entry created elsewhere in the same document can be revisited with native Forward.
    await page.evaluate((url) => {
      const state = history.state;
      history.pushState({ __TSR_index: state.__TSR_index + 1 }, "", url);
      history.back();
    }, bookmark.href);
    await expect(page).toHaveURL(source);
    const gate = await holdRemoteLink(channel);
    try {
      await page.goForward();
      await gate.wait();
      const opening = page.locator("div[role=status]").filter({ hasText: /^Opening…$/ });
      await expect(opening).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(source);
      await expect(opening).toHaveCount(0);
      const sourceInput = page
        .getByRole("region", { name: "alpha-agent terminal" })
        .getByRole("textbox");
      await sourceInput.press("a");
      await expect
        .poll(async () => (await readProbe(join(localRoot, "scene.sock"))).keys)
        .toBe("61");
    } finally {
      await gate.release();
    }
    await expect(page.getByRole("tablist", { name: "alpha tabs" })).toBeVisible();
    const input = page.getByRole("region", { name: "alpha-agent terminal" }).getByRole("textbox");
    await input.press("b");
    await expect
      .poll(async () => (await readProbe(join(localRoot, "scene.sock"))).keys)
      .toBe("6162");
    await expect(page).toHaveURL(source);
  });

  test("Cross-computer terminal open preserves first paint, history, retry and remote Peek", async ({
    page,
  }, info) => {
    test.skip(!hc, "需要隔离 core");
    test.setTimeout(150_000);
    const { local, localRoot, remote, service } = await twoComputers(page, { probes: true });
    const channel = await installChannelGate(page);
    await openBrowser(page, localRoot, local.socket, service.origin);
    const title = page.getByRole("region", { name: "Tab bar" }).getByRole("tablist");
    const input = page.getByRole("region", { name: "alpha-agent terminal" }).locator("textarea");
    const row = page.locator('[data-slot="inbox-row"]').filter({ hasText: "beta-agent" });
    await expect(row).toBeVisible({ timeout: 30_000 });
    const localHref = page.url();
    const initialLength = await page.evaluate(() => history.length);
    await page.getByRole("button", { name: "Filter by computer" }).click();
    await page.getByRole("menuitemradio", { name: "vps-tokyo" }).click();
    const first = page.locator('[data-slot="inbox-row"]').first();
    const href = await first.getAttribute("href");
    if (!href) throw new Error("Inbox 行没有可分享的终端地址");
    const shareHref = new URL(href, localHref);
    shareHref.searchParams.set("service", service.origin.origin);
    const remotePath = shareHref.pathname.split("/terminals/")[0];
    const targetName = (await first.innerText()).includes("beta-side") ? "beta-side" : "beta-agent";
    const remoteInput = page
      .getByRole("region", { name: `${targetName} terminal` })
      .locator("textarea");
    const socket = join(remote.root, targetName === "beta-side" ? "scene-side.sock" : "scene.sock");
    const localSocket = join(localRoot, "scene.sock");
    // Sample every compositor frame of the Cmd+J switch (SIGO-344): each frame is wholly the old Space or wholly the remote page with its first screen.
    const heading = await title.boundingBox();
    const area = await page.locator(".terminal-viewport:visible").first().boundingBox();
    if (!heading || !area) throw new Error("Missing source pane and title");
    const before = await referenceFrame(page);
    const gate = await holdRemoteLink(channel);
    await input.focus();
    const stop = await captureWorkbench(page);
    if (await page.evaluate(() => /Mac/.test(navigator.userAgent)))
      await page.keyboard.press("Meta+j");
    else await first.click();
    await gate.wait();
    await expect(title).toHaveAttribute("aria-label", "alpha tabs");
    await expect(page.getByText("Opening…").first()).toBeVisible();
    expect(page.url()).toBe(localHref);
    await page.keyboard.press("x");
    expect((await readProbe(localSocket)).keys).toBe("");
    expect((await readProbe(socket)).keys).toBe("");
    await gate.release();
    await expect(page).toHaveURL(
      (url) => url.pathname === remotePath && url.searchParams.get("space") === "sp-beta",
    );
    await expect(remoteInput).toBeFocused();
    const remoteHref = page.url();
    const final = await referenceFrame(page);
    const frames = await stop();
    const classify = classifyWorkbench(
      before,
      final,
      {
        标题: heading,
        色标: { ...area, width: Math.min(180, area.width), height: Math.min(110, area.height) },
      },
      [],
    );
    const samples = frames.map(({ png, time }, i) => {
      writeFileSync(info.outputPath(`jump-frame-${i}.png`), png);
      return { at: time * 1000, regions: classify(png) };
    });
    writeFileSync(info.outputPath("jump-frames.json"), JSON.stringify(samples, null, 2));
    expect(samples.some((sample) => sample.regions["色标"] === "目标")).toBe(true);
    for (const sample of samples) {
      expect(Object.values(sample.regions)).not.toContain("缺失");
      expect(sample.regions["色标"]).toBe(sample.regions["标题"]);
    }
    await page.keyboard.press("r");
    await expect.poll(async () => (await readProbe(socket)).keys).toBe("72");
    const count = initialLength + 1;
    expect(await page.evaluate(() => history.length)).toBe(count);
    await page.goBack();
    await expect(title).toHaveAttribute("aria-label", "alpha tabs");
    await expect(input).toBeFocused();

    // Once viewed, the remote terminal stays mounted in recents (ADR-0028): moving forward presents in place without waiting for the first screen, and keystrokes go straight to the remote PTY.
    await expect(page.locator("[data-scene-handoff]")).toHaveCount(0);
    await page.goForward();
    await expect(page).toHaveURL(remoteHref);
    await expect(page.getByText("Opening…")).toHaveCount(0);
    await expect(remoteInput).toBeFocused();
    await remoteInput.press("e");
    await expect.poll(async () => (await readProbe(socket)).keys).toBe("7265");
    await page.goBack();
    await expect(page).toHaveURL(localHref);
    await expect(title).toHaveAttribute("aria-label", "alpha tabs");
    await expect(input).toBeFocused();
    await input.press("a");
    await expect.poll(async () => (await readProbe(localSocket)).keys).toBe("61");
    expect((await readProbe(socket)).keys).toBe("7265");

    const remoteStatus = page
      .locator('[data-slot="computer-spaces"]')
      .filter({ hasText: "beta" })
      .locator('[data-slot="status-dot"]')
      .first();
    await hostDaemon?.stop();
    // The retained remote scene can still open until the browser sees the disconnect.
    await expect(remoteStatus).toHaveAttribute("title", "Offline", { timeout: 45_000 });
    await page.goForward();
    const failure = page.getByRole("alert").filter({ hasText: "Retry" });
    await expect(failure).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(localHref);
    await expect(title).toHaveAttribute("aria-label", "alpha tabs");
    await expect(input).toBeFocused();
    expect(await page.evaluate(() => history.length)).toBe(count);
    hostDaemon = runHostDaemon(remote.env);
    await hostDaemon.origin;
    await expect(remoteStatus).toHaveAttribute("title", "Online", { timeout: 45_000 });
    await failure.getByRole("button", { name: "Retry" }).click();
    await expect(page).toHaveURL(remoteHref, { timeout: 20_000 });
    await expect(remoteInput).toBeFocused();
    expect(await page.evaluate(() => history.length)).toBe(count);
    const direct = await page.context().newPage();
    try {
      // Open the remote terminal URL directly: only "Opening..." appears before the data channel opens, with no terminal input available.
      const directGate = await installChannelGate(direct, ["link"]);
      await direct.goto(shareHref.href);
      await expect.poll(directGate.link.held, { timeout: 20_000 }).toBeGreaterThan(0);
      await expect(direct.getByText("Opening…").first()).toBeVisible();
      await expect(direct.locator(".terminal-viewport textarea:enabled:visible")).toHaveCount(0);
      await directGate.link.release();
      await expect(direct).toHaveURL(remoteHref);
      const ready = direct
        .getByRole("region", { name: `${targetName} terminal` })
        .locator("textarea");
      await expect(ready).toBeFocused({ timeout: 20_000 });
      await ready.press("d");
      await expect.poll(async () => (await readProbe(socket)).keys).toBe("726564");
      expect((await readProbe(localSocket)).keys).toBe("61");

      const peekSocket = join(remote.root, "route-peek.sock");
      const address = remote.core.run(
        "remote-peek-probe",
        remote.repo,
        "python3",
        "-u",
        probeScript,
        peekSocket,
      );
      await expect.poll(() => existsSync(peekSocket)).toBe(true);
      const initialProbe = await readProbe(peekSocket);
      const peekHref = new URL(shareHref);
      peekHref.pathname = peekHref.pathname.replace(/[^/]+$/, address);
      await direct.goto(peekHref.href);
      await expect.poll(directGate.link.held, { timeout: 20_000 }).toBeGreaterThan(0);
      await directGate.link.release();
      const peek = direct.getByRole("dialog", { name: "remote-peek-probe peek" });
      await expect(peek.getByText("Observing · type to take control")).toBeVisible({
        timeout: 20_000,
      });
      await expect(direct).toHaveURL(
        (url) =>
          url.pathname === remotePath && url.searchParams.get("service") === service.origin.origin,
      );
      await expect(peek.locator("textarea")).toBeFocused();
      expect((await readProbe(peekSocket)).grid).toEqual(initialProbe.grid);
      expect((await readProbe(peekSocket)).keys).toBe("");
      await direct.keyboard.press("p");
      await expect.poll(async () => (await readProbe(peekSocket)).keys).toBe("70");
      expect((await readProbe(localSocket)).keys).toBe("61");
    } finally {
      await direct.close();
    }
    // Open the same unpinned remote terminal from the local workbench. Dismissing it restores
    // focus inside the destination Computer, where the source terminal is no longer visible.
    await page.goBack();
    await expect(page).toHaveURL(localHref);
    await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.getByPlaceholder("Search or run a command").fill("remote-peek-probe");
    await palette.getByRole("option", { name: /^remote-peek-probe/ }).click();
    const peek = page.getByRole("dialog", { name: "remote-peek-probe peek" });
    await expect(peek.locator("textarea")).toBeFocused();
    await expect(page).toHaveURL(remoteHref);
    await page.keyboard.press("Escape");
    await expect(peek).toHaveCount(0);
    await expect(
      page.locator(
        '[data-scene-role="active"] .terminal-viewport :focus, [data-scene-role="active"] .terminal-viewport:focus',
      ),
    ).toHaveCount(1);
  });

  for (const entry of ["Inbox", "Spaces"]) {
    test(`跨电脑目标的晚到第一屏不能覆盖后选的 Inbox（从 ${entry} 发起）；断线可重试，撤权撤下已呈现的窗格`, async ({
      page,
    }) => {
      test.skip(!hc, "需要隔离 core");
      test.setTimeout(120_000);
      const { local, localRoot, remote, service } = await twoComputers(page, { probes: true });
      const channel = await installChannelGate(page);
      await openBrowser(page, localRoot, local.socket, service.origin);
      const row = (title: string) =>
        page.locator('[data-slot="inbox-row"]').filter({ hasText: title });
      const breadcrumb = page.getByRole("region", { name: "Tab bar" }).getByRole("tablist");
      await expect(row("beta-agent")).toBeVisible({ timeout: 30_000 });
      const input = page.getByRole("textbox", { name: "Terminal input" }).first();
      await expect(breadcrumb).toHaveAttribute("aria-label", "alpha tabs");
      const spaces = page.locator('[data-slot="sidebar-spaces"]');
      await expect(row("alpha-agent")).toHaveAttribute("aria-current", "true");
      const remoteEntry = entry === "Inbox" ? row("beta-agent") : spaceRow(spaces, "beta");
      const gate = await holdRemoteLink(channel);
      await remoteEntry.click();
      await gate.wait();
      await expect(page.getByRole("status").filter({ hasText: /^Opening…$/ })).toBeVisible();
      await expect(spaceRow(spaces, "alpha")).toHaveAttribute("aria-pressed", "true");
      await expect(row("alpha-agent")).toHaveAttribute("aria-current", "true");
      await expect(row("beta-agent")).not.toHaveAttribute("aria-current");
      await row("alpha-agent").click();
      await gate.release();
      await expect(breadcrumb).toHaveAttribute("aria-label", "alpha tabs");
      await expect(input).toBeFocused();
      await input.press("a");
      await expect
        .poll(async () => (await readProbe(join(localRoot, "scene.sock"))).keys)
        .toBe("61");
      expect((await readProbe(join(remote.root, "scene.sock"))).keys).toBe("");
      await hostDaemon?.stop();
      await row("beta-agent").click();
      const failure = page.getByRole("alert").filter({ hasText: "Retry" });
      await expect(failure).toBeVisible({ timeout: 20_000 });
      await expect(breadcrumb).toHaveAttribute("aria-label", "alpha tabs");
      await expect(row("alpha-agent")).toHaveAttribute("aria-current", "true");
      await expect(input).toBeFocused();
      const remoteDot = page
        .locator('[data-slot="computer-spaces"]')
        .filter({ hasText: "beta" })
        .locator('[data-slot="status-dot"]')
        .first();
      await expect(remoteDot).toHaveAttribute("title", "Offline", { timeout: 45_000 });
      hostDaemon = runHostDaemon(remote.env);
      await hostDaemon.origin;
      await expect(remoteDot).toHaveAttribute("title", "Online", { timeout: 45_000 });
      const selectionFrames = await page.evaluateHandle(() => {
        const frames = new Set<string>();
        let frame: number;
        function sample() {
          const space = document.querySelector('[data-slot="space-row"][aria-pressed="true"]');
          const agent = document.querySelector(
            '[data-slot="inbox-row"][aria-current] [data-slot="inbox-title"]',
          );
          frames.add(`${space?.getAttribute("data-space-id")}/${agent?.textContent}`);
          frame = requestAnimationFrame(sample);
        }
        sample();
        return () => {
          cancelAnimationFrame(frame);
          return [...frames];
        };
      });
      await failure.getByRole("button", { name: "Retry" }).click();
      await expect(breadcrumb).toHaveAttribute("aria-label", "beta tabs", { timeout: 20_000 });
      await expect(spaceRow(spaces, "beta")).toHaveAttribute("aria-pressed", "true");
      await expect(row("beta-agent")).toHaveAttribute("aria-current", "true");
      await expect(row("alpha-agent")).not.toHaveAttribute("aria-current");
      await page.evaluate(() => new Promise<number>(requestAnimationFrame));
      expect(await selectionFrames.evaluate((finish) => finish())).toEqual([
        "sp-alpha/alpha-agent",
        "sp-beta/beta-agent",
      ]);
      await selectionFrames.dispose();
      const id = /^\s*([0-9a-f]{12})\s/m.exec(runDevices(remote.env).output)?.[1];
      if (!id) throw new Error("隔离目标没有登记测试浏览器");
      expect((await runDevicesAsync(remote.env, "revoke", id)).code).toBe(0);
      await expect(page.getByRole("region", { name: "Terminal screen" })).toHaveCount(0, {
        timeout: 20_000,
      });
      await expect(page.locator("[data-scene-handoff]")).toHaveCount(0);
    });
  }

  test("另一台电脑经中继：持有的终端 kitty 查询恰好应答一次、窗口像素来自格子 FACTS，kitten icat 画出图片 (SIGO-353)", async ({
    page,
  }) => {
    test.skip(!hc, "需要隔离 core");
    test.setTimeout(120_000);
    const { local, localRoot, remote, service } = await twoComputers(page, { shell: true });
    const screen = await captureScreen(page);
    await openBrowser(page, localRoot, local.socket, service.origin);
    for (const [, id] of runDevices(remote.env).output.matchAll(
      /^\s*([0-9a-f]{12})\s.*New device, unconfirmed$/gm,
    ))
      if (id) expect((await runDevicesAsync(remote.env, "confirm", id)).code).toBe(0);
    const beta = spaceRow(page.locator('[data-slot="sidebar-spaces"]'), "beta");
    await expect(beta).toBeVisible({ timeout: 30_000 });
    await beta.click();
    const title = page.getByRole("region", { name: "Tab bar" }).getByRole("tablist");
    await expect(title).toHaveAttribute("aria-label", "beta tabs", { timeout: 20_000 });
    // The beta shell's own pane (the stage keeps other computers' panes mounted off screen).
    const shell = page.locator('[data-slot="pane-card"]').filter({ hasText: "beta-shell" });
    const text = () => screen(shell.locator(".terminal-viewport canvas:visible"));
    await expect.poll(text, { timeout: 20_000 }).toContain("$");
    const type = async (command: string) => {
      await shell.getByRole("region", { name: "Terminal screen" }).click();
      await page.keyboard.type(command);
      await page.keyboard.press("Enter");
    };

    // The first key takes control of the remote shell over Relay; the probe's kitty query is answered once by this browser's VT,
    // and the remote core answers CSI 14 t from the cell pixels this browser reported.
    await type(`python3 -u ${kittyProbe} 1.5; stty size`);
    await expect
      .poll(text, { timeout: 20_000 })
      .toMatch(/kitty-answers=\d+ window=\S+\s*\n\s*\d+ \d+/);
    const probed = /kitty-answers=(\d+) window=(\d+)x(\d+)\s*\n\s*(\d+) (\d+)/.exec(await text());
    const [, answers, width, height, rows, cols] = probed ?? [];
    expect(answers, await text()).toBe("1");
    expect(Number(width)).toBeGreaterThan(0);
    expect(Number(height)).toBeGreaterThan(0);

    test.skip(!kitten, "kitty 的 kitten 不在：只验证了查询应答与像素尺寸");
    const image = join(remote.root, "magenta.png");
    writeFileSync(image, magentaPng(96));
    const size = `--use-window-size ${cols},${rows},${width},${height}`;
    await type(`${kitten} icat ${size} --detect-support; echo detect=$?`);
    await expect.poll(text, { timeout: 20_000 }).toMatch(/detect=\d/);
    expect(await text()).toContain("detect=0");
    await type(`clear; ${kitten} icat ${size} --align left ${image}; echo AFTER`);
    await expect.poll(text, { timeout: 20_000 }).toContain("AFTER");
    await expect.poll(() => magentaArea(page), { timeout: 20_000 }).toBeDefined();
    await page.screenshot({ path: join(evidenceDir("SIGO-353"), "kitten-icat-relay.png") });
  });

  test("revocation releases a retained remote screen and blocks the old terminal link", async ({
    page,
  }) => {
    test.skip(!hc, "需要隔离 core");
    test.setTimeout(90_000);
    const { local, localRoot, remote, service } = await twoComputers(page, { probes: true });
    await openBrowser(page, localRoot, local.socket, service.origin);
    const target = page.locator('[data-slot="inbox-row"]').filter({ hasText: "beta-agent" });
    const source = page.locator('[data-slot="inbox-row"]').filter({ hasText: "alpha-agent" });
    const title = page.getByRole("region", { name: "Tab bar" }).getByRole("tablist");
    await expect(target).toBeVisible({ timeout: 30000 });
    const href = await target.getAttribute("href");
    const [, environmentId, , address] =
      /\/computers\/([^/]+)\/terminals\/([^/]+)\/([^/?]+)/.exec(href ?? "") ?? [];
    if (!href || !environmentId || !address) throw new Error("Missing remote terminal link.");
    const mounts = () => remoteMounts(page, environmentId, address);
    const remoteSocket = join(remote.root, "scene.sock");
    // Open once: remote takes control at this pane's size.
    await target.click();
    await expect(title).toHaveAttribute("aria-label", "beta tabs");
    await expect.poll(mounts).toEqual({ mounted: true, ready: true });
    await source.click();
    await expect(title).toHaveAttribute("aria-label", "alpha tabs");
    // After returning to local, it stays in recents with its data stream mounted (ADR-0028 mount policy), so clicking again presents in place.
    await page.waitForTimeout(1000);
    expect(await mounts()).toEqual({ mounted: true, ready: true });
    await target.click();
    await expect(title).toHaveAttribute("aria-label", "beta tabs");
    await expect(page.getByText("Opening…")).toHaveCount(0);
    await source.click();
    await expect(title).toHaveAttribute("aria-label", "alpha tabs");
    const taken = await readProbe(remoteSocket);
    const id = /^\s*([0-9a-f]{12})\s/m.exec(runDevices(remote.env).output)?.[1];
    if (!id) throw new Error("隔离目标没有登记测试浏览器");
    expect((await runDevicesAsync(remote.env, "revoke", id)).code).toBe(0);
    // Revocation immediately closes this computer's data channel, invalidating its background-mounted first screen.
    await expect.poll(mounts, { timeout: 20_000 }).toMatchObject({ ready: false });
    await expect(target).toHaveCount(0);
    await expect(title).toHaveAttribute("aria-label", "alpha tabs");
    await expect(page.getByRole("textbox", { name: "Terminal input" }).first()).toBeFocused();
    await page.keyboard.press("a");
    await expect.poll(async () => (await readProbe(join(localRoot, "scene.sock"))).keys).toBe("61");

    const oldLink = await page.context().newPage();
    try {
      await oldLink.goto(new URL(href, page.url()).href);
      await expect(oldLink.getByText("revoked on this computer")).toBeVisible({ timeout: 20_000 });
      await expect(oldLink.locator(".terminal-viewport canvas")).toHaveCount(0);
    } finally {
      await oldLink.close();
    }
    // After revocation, the remote PTY received no input and was not resized by this browser. Resetting to default 200x120
    // on stream disconnect is core-side behavior (see take-in-channel.spec), not a client resize.
    const after = await readProbe(remoteSocket);
    expect(taken.keys).toBe("");
    expect(after.keys).toBe("");
    expect(after.pid).toBe(taken.pid);
    const before = taken.winchGrids ?? [];
    const since = after.winchGrids ?? [];
    expect(since.slice(0, before.length)).toEqual(before);
    expect(since.slice(before.length).filter((grid) => grid !== "200x120")).toEqual([]);
  });

  test("等远程第一屏时撤权，迟到的第一屏不再呈现", async ({ page }) => {
    test.skip(!hc, "需要隔离 core");
    test.setTimeout(60_000);
    const { local, localRoot, remote, service } = await twoComputers(page, { probes: true });
    const channel = await installChannelGate(page);
    await openBrowser(page, localRoot, local.socket, service.origin);
    const target = page.locator('[data-slot="inbox-row"]').filter({ hasText: "beta-agent" });
    await expect(target).toBeVisible({ timeout: 30_000 });
    const gate = await holdRemoteLink(channel);
    await target.click();
    await gate.wait();
    const id = /^\s*([0-9a-f]{12})\s/m.exec(runDevices(remote.env).output)?.[1];
    if (!id) throw new Error("隔离目标没有登记测试浏览器");
    expect((await runDevicesAsync(remote.env, "revoke", id)).code).toBe(0);
    await gate.release();
    await expect(page.getByRole("alert").filter({ hasText: "Retry" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole("tablist", { name: "alpha tabs" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Terminal input" }).first()).toBeFocused();
    expect((await readProbe(join(remote.root, "scene.sock"))).keys).toBe("");
  });

  for (const cancel of [false, true]) {
    test(
      cancel
        ? "等远程第一屏时点回原窗格取消，原窗格恢复真实输入"
        : "远程第一屏晚于下一次 Inbox 选择时，按键只进后选的终端",
      async ({ page }) => {
        test.skip(!hc, "需要隔离 core");
        test.setTimeout(90_000);
        const { local, localRoot, remote, service } = await twoComputers(page, { probes: true });
        const channel = await installChannelGate(page);
        await openBrowser(page, localRoot, local.socket, service.origin);
        const row = (name: string) =>
          page.locator('[data-slot="inbox-row"]').filter({ hasText: name });
        const title = page.getByRole("region", { name: "Tab bar" }).getByRole("tablist");
        await expect(row("beta-agent")).toBeVisible({ timeout: 30_000 });
        const front = page.locator('[data-scene-role="active"] .terminal-viewport canvas').first();
        const source = await front.elementHandle();
        const remoteKeys = async () => (await readProbe(join(remote.root, "scene.sock"))).keys;
        // Hold the remote "first screen complete" notice: take-control and resize have already gone to remote over the data channel while the main area waits.
        await channel.ready.hold();
        await row("beta-agent").click();
        await expect.poll(channel.ready.held).toBeGreaterThan(0);
        await expect(title).toHaveAttribute("aria-label", "alpha tabs");
        expect(
          await source.evaluate((canvas) => canvas.isConnected && canvas.clientWidth > 0),
        ).toBe(true);
        await page.keyboard.press("q");
        expect(await remoteKeys()).toBe("");
        expect((await readProbe(join(localRoot, "scene.sock"))).keys).toBe("");

        await row(cancel ? "alpha-agent" : "alpha-side").click();
        await channel.ready.release();
        await expect(title).toHaveAttribute("aria-label", "alpha tabs");
        await expect(page.locator("[data-scene-handoff]")).toHaveCount(0);
        const inputs = page.getByRole("textbox", { name: "Terminal input" });
        await expect(cancel ? inputs.first() : inputs.last()).toBeFocused();
        await page.keyboard.press("a");
        const targetProbe = join(localRoot, cancel ? "scene.sock" : "scene-side.sock");
        await expect.poll(async () => (await readProbe(targetProbe)).keys).toBe("61");
        expect(await remoteKeys()).toBe("");
      },
    );
  }

  test("等远程第一屏时中继断线，原场景保留焦点并丢弃等待期间的按键", async ({ page }) => {
    test.skip(!hc, "需要隔离 core");
    test.setTimeout(90_000);
    const { local, localRoot, remote, service } = await twoComputers(page, { probes: true });
    const channel = await installChannelGate(page);
    await openBrowser(page, localRoot, local.socket, service.origin);
    const target = page.locator('[data-slot="inbox-row"]').filter({ hasText: "beta-agent" });
    await expect(target).toBeVisible({ timeout: 30000 });
    const source = page.locator('[data-scene-role="active"] textarea').first();
    await source.press("s");
    const keys = async (root: string) => (await readProbe(join(root, "scene.sock"))).keys;
    await expect.poll(() => keys(localRoot)).toBe("73");
    const url = page.url();
    const length = await page.evaluate(() => history.length);
    const gate = await holdRemoteLink(channel);
    await target.click();
    await gate.wait();
    await page.keyboard.press("q");
    expect(await keys(remote.root)).toBe("");
    await hostDaemon?.stop();
    await expect(page.getByRole("alert").filter({ hasText: "Retry" })).toBeVisible({
      timeout: 20_000,
    });
    await gate.release();
    await expect(page.getByRole("tablist", { name: "alpha tabs" })).toBeVisible();
    await expect(source).toBeFocused();
    await expect(page).toHaveURL(url);
    expect(await page.evaluate(() => history.length)).toBe(length);
    await page.keyboard.press("a");
    await expect.poll(() => keys(localRoot)).toBe("7361");
    expect(await keys(remote.root)).toBe("");
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Close settings" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Retry" })).toBeVisible();
    await expect(page).toHaveURL(url);
  });

  test("两台电脑挂同一账号：侧栏两组各自的 Space、分支和 Inbox，筛选只看一台，远端掉线显示离线点 @desktop", async ({
    page,
  }) => {
    test.skip(
      process.env.SIGO_TEST_DESKTOP !== "1" || !hc,
      "需要可运行 Electron 的图形会话及隔离测试用的 hc。",
    );
    test.setTimeout(240_000);
    const { localRoot, service, github, evidence } = await twoComputers(page);

    // Desktop signed out: only the local group is shown, with no "All computers" filter.
    app = await launchDesktop(localRoot, service.origin);
    const window = await app.firstWindow({ timeout: 10_000 });
    const spaces = window.locator('[data-slot="sidebar-spaces"]');
    await expect(spaceRow(spaces, "alpha")).toBeVisible({ timeout: 20_000 });
    await expect(spaces.locator('[data-slot="computer-spaces"]')).toHaveCount(1);
    await expect(window.getByRole("button", { name: "Filter by computer" })).toHaveCount(0);
    await window.screenshot({ path: join(evidence, "cross-computer-signed-out.png") });

    // Signed into the same Account: two groups in sidebar with local first; remote header shows Account name and online dot, and Spaces show branch and behind count.
    await signInDesktop(app, window, service, github);
    await expect(window.getByRole("region", { name: "Account" })).toContainText("Ada Lovelace");
    await window.goto(new URL("/", window.url()).href);
    const localPath = await localWorkbench(window);
    await expect(spaces.locator('[data-slot="computer-spaces"]')).toHaveCount(2, {
      timeout: 30_000,
    });
    const home = group(spaces, 0);
    const tokyo = group(spaces, 1);
    await expect(tokyo).toHaveAttribute("aria-label", "vps-tokyo");
    await expect(spaceRow(home, "alpha")).toBeVisible();
    await expect(spaceRow(home, "beta")).toHaveCount(0);
    await expect(tokyo.locator('[data-slot="status-dot"]').first()).toHaveAttribute(
      "title",
      "Online",
      { timeout: 30_000 },
    );
    await expect(spaceRow(tokyo, "beta").locator('[data-slot="space-branch"]')).toHaveText("main", {
      timeout: 30_000,
    });
    await expect(spaceRow(tokyo, "alpha")).toHaveCount(0);
    // Inbox aggregates agents from both computers: subtitles show each Space name.
    const inbox = window.locator('[data-slot="sidebar-inbox"]');
    const agentRow = (title: string) =>
      inbox.locator('[data-slot="inbox-row"]').filter({ hasText: title });
    await expect(agentRow("alpha-agent")).toBeVisible({ timeout: 30_000 });
    await expect(agentRow("beta-agent")).toBeVisible({ timeout: 30_000 });
    await expect(agentRow("beta-agent").locator('[data-slot="inbox-space"]')).toHaveText("beta");
    await expect(agentRow("alpha-agent").locator('[data-slot="inbox-space"]')).toHaveText("alpha");
    // Decision 0063: no bottom status bar; both computers show Online dots in the sidebar Spaces list.
    await expect(window.getByRole("contentinfo", { name: "Status bar" })).toHaveCount(0);
    await expect(
      spaces.locator('[data-slot="computer-spaces"] [data-slot="status-dot"][title="Online"]'),
    ).toHaveCount(2, { timeout: 30_000 });
    await window.screenshot({ path: join(evidence, "cross-computer-all.png") });

    // Filter to vps-tokyo: Inbox and Spaces show only that computer; Cmd+K still searches every authorized computer.
    const filter = window.getByRole("button", { name: "Filter by computer" });
    await expect(filter).toHaveText("All computers");
    await filter.click();
    await window.getByRole("menuitemradio", { name: "vps-tokyo" }).click();
    await expect(filter).toHaveText("vps-tokyo");
    await expect(spaces.locator('[data-slot="computer-spaces"]')).toHaveCount(1);
    await expect(spaceRow(spaces, "beta")).toBeVisible();
    await expect(spaceRow(spaces, "alpha")).toHaveCount(0);
    await expect(agentRow("beta-agent")).toBeVisible();
    await expect(agentRow("alpha-agent")).toHaveCount(0);
    await window.screenshot({ path: join(evidence, "cross-computer-filtered.png") });
    // Root search is Cmd+K (SIGO-738).
    await nativeKey(app, "K", ["meta"]);
    const palette = window.getByRole("dialog", { name: "Command palette" });
    // SIGO-736: the filter only raises vps-tokyo's items; the other computer's snapshot stays searchable.
    const paletteSearch = palette.getByRole("combobox");
    await paletteSearch.fill("beta");
    await expect(palette.getByRole("option").first()).toContainText("beta");
    await paletteSearch.fill("alpha");
    await expect(palette.getByRole("option", { name: /^alpha\b/ }).first()).toBeVisible();
    await expect(palette.locator('[data-kind="space"]').filter({ hasText: "alpha" })).toHaveCount(
      1,
    );
    // SIGO-741: a terminal on another computer cannot open beside the local focused pane: no Cmd+Enter hint, no
    // such action, and Cmd+Enter opens nothing instead of falling back to a normal open.
    // A local terminal can open beside the focused local pane, so the hint below is absent only because of the computer.
    await paletteSearch.fill("alpha-agent");
    await expect(palette.getByRole("option").first()).toContainText("alpha-agent");
    await expect(palette).toContainText("⌘↵ Open in right pane");
    await paletteSearch.fill("beta-agent");
    const betaAgent = palette.getByRole("option").first();
    await expect(betaAgent).toHaveAttribute("data-kind", "terminal");
    await expect(betaAgent).toContainText("beta-agent");
    await expect(palette).not.toContainText("Open in right pane");
    const beforeAlternate = window.url();
    await window.keyboard.press("Meta+Enter");
    await expect(palette).toBeVisible();
    expect(window.url()).toBe(beforeAlternate);
    await window.keyboard.press("Meta+k");
    const betaActions = palette.getByRole("region", { name: /^Actions for / });
    await expect(betaActions.getByRole("option")).toHaveText([/^Open↵$/, /^Add to Favorites/]);
    await window.keyboard.press("Escape");
    await expect(betaActions).toHaveCount(0);
    // Esc clears the query first, then closes (ADR-0065).
    await window.keyboard.press("Escape");
    await window.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);
    // Filter persists per device: stays vps-tokyo after reload.
    await window.reload();
    await expect(window.getByRole("button", { name: "Filter by computer" })).toHaveText(
      "vps-tokyo",
      {
        timeout: 20_000,
      },
    );
    await window.getByRole("button", { name: "Filter by computer" }).click();
    await window.getByRole("menuitemradio", { name: "All computers" }).click();
    await expect(spaces.locator('[data-slot="computer-spaces"]')).toHaveCount(2, {
      timeout: 20_000,
    });

    // SIGO-118 A2: cross-computer jumps swap only the main area without remounting the sidebar. Collapse Spaces, then press Cmd+J to jump to the Needs-you terminal on the other computer:
    // focus goes to the pane and Spaces stays collapsed; then collapse Inbox and go back to local, and Inbox stays collapsed.
    await spaces.getByRole("button", { name: /^Spaces/ }).click();
    await expect(spaces).toHaveAttribute("data-state", "closed");
    const remoteTerminal = (url: URL) => isOtherComputer(url, localPath);
    // Begin with the local terminal focused, so Cmd+J visits the remote entry.
    await window.getByRole("region", { name: "alpha-agent terminal" }).locator("textarea").focus();
    await nativeKey(app, "J", ["meta"]);
    await expect(window).toHaveURL(remoteTerminal, { timeout: 20_000 });
    await expect(
      window.getByRole("region", { name: "beta-agent terminal" }).locator("textarea"),
    ).toBeFocused();
    await expect(spaces).toHaveAttribute("data-state", "closed");
    await inbox.getByRole("button", { name: /^Inbox/ }).click();
    await expect(inbox).toHaveAttribute("data-state", "closed");
    await window.goBack();
    await expect(window).toHaveURL((url) => !remoteTerminal(url), { timeout: 20_000 });
    await expect(inbox).toHaveAttribute("data-state", "closed");
    await inbox.getByRole("button", { name: /^Inbox/ }).click();
    await spaces.getByRole("button", { name: /^Spaces/ }).click();
    await expect(spaces).toHaveAttribute("data-state", "open");
    await window.goto(new URL(localPath, window.url()).href);
    await expect(spaces.locator('[data-slot="computer-spaces"]')).toHaveCount(2, {
      timeout: 30_000,
    });

    // Open the remote terminal from Inbox: main area enters that computer's beta Space and gives input focus to the target pane.
    await agentRow("beta-agent").click();
    await expect(window).toHaveURL(
      (url) => isOtherComputer(url, localPath) && url.searchParams.has("space"),
      { timeout: 20_000 },
    );
    const pane = window.getByRole("region", { name: "beta-agent terminal" });
    await expect(pane).toBeVisible({ timeout: 30_000 });
    await expect(pane.locator(".terminal-viewport textarea")).toBeFocused();
    await expect(spaceRow(group(spaces, 1), "beta")).toHaveAttribute("aria-pressed", "true");
    await expect(agentRow("beta-agent")).toHaveAttribute("aria-current", "true");
    await expect(agentRow("alpha-agent")).not.toHaveAttribute("aria-current");
    // Remote pane header shows that computer's beta main worktree.
    await expect(pane).toContainText("beta · main", { timeout: 30_000 });

    // The remote Computer goes offline while its Spaces and last Terminal frame stay visible.
    await hostDaemon?.stop();
    await expect(group(spaces, 1).locator('[data-slot="status-dot"]').first()).toHaveAttribute(
      "title",
      "Offline",
      { timeout: 45_000 },
    );
    await expect(spaceRow(group(spaces, 1), "beta")).toBeVisible();
    const transport = window.locator(
      '[data-slot="workbench-connection-banner"][data-scope="client_transport"]',
    );
    await expect(transport).toBeVisible({ timeout: 45_000 });
    await expect(transport).toHaveText(/^Reconnecting/u);
    await expect(pane.locator("canvas")).toHaveCount(1);
    await expect(window.locator('[data-slot="pane-lost-bar"]')).toHaveCount(0);
    // Only the local computer remains online in the sidebar.
    await expect(
      spaces.locator('[data-slot="computer-spaces"] [data-slot="status-dot"][title="Online"]'),
    ).toHaveCount(1);
    await window.screenshot({ path: join(evidence, "cross-computer-offline.png") });

    // SIGO-736: the offline computer's last authorized snapshot stays searchable and says Offline; a Command that
    // needs that computer online is disabled with its reason.
    await window.getByRole("button", { name: "Filter by computer" }).click();
    await window.getByRole("menuitemradio", { name: "vps-tokyo" }).click();
    await window
      .getByRole("complementary", { name: "Sidebar" })
      .getByRole("button", { name: "Jump to terminal or Space" })
      .click();
    const offlinePalette = window.getByRole("dialog", { name: "Command palette" });
    const offlineSearch = offlinePalette.getByRole("combobox");
    await offlineSearch.fill("beta");
    const betaSpace = offlinePalette.locator('[data-kind="space"]').filter({ hasText: "beta" });
    await expect(betaSpace).toContainText("vps-tokyo · Offline");
    await expect(betaSpace).toContainText("Space");
    await offlineSearch.fill("New Space");
    const newSpace = offlinePalette.getByRole("option", { name: /^New Space/ });
    await expect(newSpace).toHaveAttribute("aria-disabled", "true");
    await expect(newSpace).toContainText("Computer offline");
    await window.screenshot({ path: join(evidence, "cross-computer-offline-palette.png") });
    // Esc clears the query first, then closes (ADR-0065).
    await window.keyboard.press("Escape");
    await window.keyboard.press("Escape");
  });

  test("远端电脑撤销本机：组头「无法访问」；那台电脑恢复后点「重试」立刻重新接入 @desktop", async ({
    page,
  }) => {
    test.skip(
      process.env.SIGO_TEST_DESKTOP !== "1" || !hc,
      "需要可运行 Electron 的图形会话及隔离测试用的 hc。",
    );
    test.setTimeout(240_000);
    const { localRoot, remote, service, github, evidence } = await twoComputers(page);
    app = await launchDesktop(localRoot, service.origin);
    const window = await app.firstWindow({ timeout: 10_000 });
    const spaces = window.locator('[data-slot="sidebar-spaces"]');
    await expect(spaceRow(spaces, "alpha")).toBeVisible({ timeout: 20_000 });
    await signInDesktop(app, window, service, github);
    await window.goto(new URL("/", window.url()).href);
    const tokyo = group(spaces, 1);
    const dot = tokyo.locator('[data-slot="status-dot"]').first();
    await expect(dot).toHaveAttribute("title", "Online", { timeout: 45_000 });

    // Online dot may light up first from the Account list's online status: wait until desktop actually connects via Relay (reads that computer's Spaces and appears in devices list).
    await expect(spaceRow(tokyo, "beta")).toBeVisible({ timeout: 45_000 });
    const listedDevice = () => /^\s+([0-9a-f]{12})\s/m.exec(runDevices(remote.env).output)?.[1];
    await expect.poll(listedDevice, { timeout: 30_000 }).toBeDefined();
    // That computer revokes this device: next directory read is rejected, group header shows "Unable to access" with "Retry".
    const desktopDevice = listedDevice();
    expect(desktopDevice).toBeDefined();
    expect((await runDevicesAsync(remote.env, "revoke", desktopDevice!)).code).toBe(0);
    await expect(dot).toHaveAttribute("title", "Unable to access", { timeout: 45_000 });
    const refused = tokyo.locator('[data-slot="computer-refused"]');
    await expect(refused).toContainText("This computer refused access");
    await window.screenshot({ path: join(evidence, "remote-refused.png") });

    // That computer restores this device: after rejection, the header stops polling on its own and stays "Unable to access" (does not auto-recover on the 10s poll)...
    expect((await runDevicesAsync(remote.env, "restore", desktopDevice!)).code).toBe(0);
    await window.waitForTimeout(12_000);
    await expect(dot).toHaveAttribute("title", "Unable to access");
    // ...clicking "Retry" re-reads the directory, reconnects, and returns to Online.
    await refused.getByRole("button", { name: "Retry" }).click();
    await expect(dot).toHaveAttribute("title", "Online", { timeout: 30_000 });
    await expect(refused).toHaveCount(0);
    await expect(spaceRow(tokyo, "beta")).toBeVisible({ timeout: 30_000 });
    await window.screenshot({ path: join(evidence, "remote-retried.png") });
  });

  test("升级：主进程存的旧设备钥文件被清掉，桌面渲染进程按新设备经 grant 接入，那台电脑提示「新设备已连接」 @desktop", async ({
    page,
  }) => {
    test.skip(
      process.env.SIGO_TEST_DESKTOP !== "1" || !hc,
      "需要可运行 Electron 的图形会话及隔离测试用的 hc。",
    );
    test.setTimeout(240_000);
    const { localRoot, remote, service, github, evidence } = await twoComputers(page);
    // Pre-upgrade desktop kept safeStorage-encrypted per-computer device keys in userData (`remote-devices.bin` since SIGO-112).
    const legacy = join(localRoot, "desktop", "remote-devices.bin");
    mkdirSync(dirname(legacy), { recursive: true });
    writeFileSync(legacy, "legacy device keys");
    app = await launchDesktop(localRoot, service.origin);
    const window = await app.firstWindow({ timeout: 10_000 });
    const spaces = window.locator('[data-slot="sidebar-spaces"]');
    await expect(spaceRow(spaces, "alpha")).toBeVisible({ timeout: 20_000 });
    expect(existsSync(legacy)).toBe(false);
    // No devices exist on that computer yet.
    expect(runDevices(remote.env).output).toContain("No devices can access this computer yet");

    // After signing in, sidebar connects to that computer via the renderer's Relay client: Relay WebSocket originates directly from the workbench page.
    const sockets: string[] = [];
    window.on("websocket", (socket) => sockets.push(socket.url()));
    await signInDesktop(app, window, service, github);
    await window.goto(new URL("/", window.url()).href);
    const tokyo = group(spaces, 1);
    await expect(tokyo.locator('[data-slot="status-dot"]').first()).toHaveAttribute(
      "title",
      "Online",
      { timeout: 45_000 },
    );
    await expect(spaceRow(tokyo, "beta")).toBeVisible({ timeout: 30_000 });
    const remoteId = sockets
      .map((url) => /\/v1\/environments\/([0-9a-f-]{36})\/browser$/.exec(url)?.[1])
      .find(Boolean);
    expect(remoteId, sockets.join("\n")).toBeDefined();
    // That computer treats desktop as a newly connected device via Account: self-reported kind is "computer" (not browser guessed from User-Agent), pending confirmation.
    const notice =
      /New device connected: (.+) \(computer\) just connected to this computer through your account\./.exec(
        hostDaemon?.output() ?? "",
      );
    expect(notice, hostDaemon?.output()).not.toBeNull();
    expect(notice?.[1]).not.toMatch(/Chrome|Electron|browser/i);
    expect(runDevices(remote.env).output).toMatch(
      /computer {2}Account sign-in.*New device, unconfirmed/,
    );
    // Device key lives in renderer IndexedDB (non-exportable); main process never recreates the legacy file.
    expect(existsSync(legacy)).toBe(false);

    // Observe and take control: open the probe terminal on that computer; probe receives no bytes while observing, first keystroke takes control, and bytes land in that computer's PTY.
    const probeSocket = join(remote.root, "probe.sock");
    const probeAddress = remote.core.run(
      "remote-probe",
      remote.root,
      "python3",
      "-u",
      probeScript,
      probeSocket,
    );
    // Read that core's id from beta-agent's link in Inbox (`/computers/<id>/terminals/<core>/<address>`).
    const betaRow = window
      .locator('[data-slot="inbox-row"]')
      .filter({ hasText: "beta-agent" })
      .first();
    await expect(betaRow).toHaveAttribute("href", /\/terminals\//, { timeout: 30_000 });
    const betaHref = await betaRow.getAttribute("href");
    const coreId = /\/terminals\/([^/]+)\//.exec(betaHref ?? "")?.[1];
    expect(coreId, betaHref ?? "").toBeDefined();
    await window.goto(
      new URL(`/computers/${remoteId}/terminals/${coreId}/${probeAddress}`, window.url()).href,
    );
    const probePeek = window.getByRole("dialog", { name: "remote-probe peek" });
    await expect(probePeek.getByText("Observing · type to take control")).toBeVisible({
      timeout: 30_000,
    });
    await expect(probePeek.locator("textarea")).toBeFocused();
    await expect
      .poll(async () => (await readProbe(probeSocket)).keys, { timeout: 20_000 })
      .toBe("");
    await window.keyboard.type("B");
    await expect
      .poll(async () => (await readProbe(probeSocket)).keys, { timeout: 20_000 })
      .toBe("42");
    await window.screenshot({ path: join(evidence, "cross-computer-upgrade.png") });
  });

  test("对远端电脑新建 Space 和终端：等那台电脑批准前没有 `+`，批准后组头 `+` 和新建终端都落在那台 core 上 @desktop", async ({
    page,
  }) => {
    test.skip(
      process.env.SIGO_TEST_DESKTOP !== "1" || !hc,
      "需要可运行 Electron 的图形会话及隔离测试用的 hc。",
    );
    test.setTimeout(240_000);
    const { localRoot, local, remote, service, github, evidence } = await twoComputers(page, {
      approval: true,
    });
    app = await launchDesktop(localRoot, service.origin);
    const window = await app.firstWindow({ timeout: 10_000 });
    const spaces = window.locator('[data-slot="sidebar-spaces"]');
    await expect(spaceRow(spaces, "alpha")).toBeVisible({ timeout: 20_000 });
    await signInDesktop(app, window, service, github);
    await window.goto(new URL("/", window.url()).href);
    const localPath = await localWorkbench(window);
    await expect(spaces.locator('[data-slot="computer-spaces"]')).toHaveCount(2, {
      timeout: 30_000,
    });
    const home = group(spaces, 0);
    const tokyo = group(spaces, 1);
    const create = (computer: Locator) =>
      computer.getByRole("button", { name: "New Space on this computer" });

    // That computer has "Require approval for new devices" enabled: group header shows amber pending dot and verification code, without `+`; absent from New terminal destinations too.
    await expect(tokyo.locator('[data-slot="status-dot"]').first()).toHaveAttribute(
      "title",
      "Waiting for approval on this computer",
      { timeout: 30_000 },
    );
    const approval = tokyo.locator('[data-slot="computer-approval"]');
    await expect(approval).toContainText(/Verification code [0-9A-Z]{4}-[0-9A-Z]{4}/);
    await expect(create(home)).toBeVisible();
    await expect(create(tokyo)).toHaveCount(0);
    await window.screenshot({ path: join(evidence, "remote-create-approval.png") });
    const newTerminal = window.getByRole("button", { name: "New terminal", exact: true });
    await newTerminal.click();
    const dialog = window.getByRole("dialog", { name: "New terminal" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Where" }).click();
    await expect(
      window.getByRole("menuitemradio", { name: /alpha|Home directory/ }).first(),
    ).toBeVisible();
    await expect(window.getByRole("group", { name: "vps-tokyo" })).toHaveCount(0);
    await window.keyboard.press("Escape");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);

    // Approve on that computer by verification code: group header turns Online and `+` appears.
    let pending: string | undefined;
    await expect
      .poll(
        async () => {
          const code = /Verification code ([0-9A-Z]{4}-[0-9A-Z]{4})/.exec(
            (await approval.textContent()) ?? "",
          )?.[1];
          if (!code) return;
          const listed = runDevices(remote.env).output;
          pending = new RegExp(`^\\s*([0-9a-f]{12})\\s.*Verification code ${code}`, "m").exec(
            listed,
          )?.[1];
          return pending;
        },
        { message: "The remote approval must match the verification code shown by Desktop." },
      )
      .toBeDefined();
    if (!pending) throw new Error("Missing matching remote approval.");
    const approved = await runDevicesAsync(remote.env, "approve", pending);
    expect(approved.code, approved.output).toBe(0);
    await expect(tokyo.locator('[data-slot="status-dot"]').first()).toHaveAttribute(
      "title",
      "Online",
      { timeout: 45_000 },
    );
    await expect(create(tokyo)).toBeVisible({ timeout: 30_000 });

    // Group header `+` (SIGO-197 one-step create): creates a Space, initial tab, and shell directly on that computer's core and switches main area to it;
    // name is auto-generated from that computer's home dir, then renamed to gamma by double-clicking the breadcrumb.
    const previous = new Set(
      (await readCoreLayout(remote.core.socket)).value.spaces.map(({ id }) => id),
    );
    await create(tokyo).click();
    await expect
      .poll(async () => (await readCoreLayout(remote.core.socket)).value.spaces.length)
      .toBe(previous.size + 1);
    const created = (await readCoreLayout(remote.core.socket)).value.spaces.find(
      ({ id }) => !previous.has(id),
    )!;
    await expect(window).toHaveURL(
      (url) => isOtherComputer(url, localPath) && url.searchParams.get("space") === created.id,
      { timeout: 20_000 },
    );
    await expect(tokyo.locator(`[data-space-id="${created.id}"]`)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      window.locator(
        `.window-scene-slot[data-scene-role="active"] .workbench-tree[data-scene-space="${created.id}"]:not([hidden])`,
      ),
    ).toBeVisible();
    await group(spaces, 1)
      .locator('[data-slot="space-row"][aria-pressed="true"]')
      .click({ button: "right" });
    await window.getByRole("menuitem", { name: "Rename Space" }).click();
    await window.getByLabel("Space name").fill("gamma");
    await window.getByLabel("Space name").press("Enter");
    await expect(spaceRow(group(spaces, 1), "gamma")).toHaveAttribute("aria-pressed", "true", {
      timeout: 30_000,
    });
    const remoteLayout = await readCoreLayout(remote.core.socket);
    const gamma = remoteLayout.value.spaces.find(({ name }) => name === "gamma");
    const gammaTerminal = gamma?.tabs[0]?.root.children[0]?.content?.terminal;
    expect(gamma?.id).toBe(created.id);
    expect(gammaTerminal).toMatch(/^t\d+$/);
    expect(remote.core.terminals()).toContain(gammaTerminal);
    // Local core does not have gamma.
    expect((await readCoreLayout(local.socket)).value.spaces.map(({ name }) => name)).toEqual([
      "alpha",
    ]);
    await window.screenshot({ path: join(evidence, "remote-create-space.png") });

    // Return to local alpha, open New terminal, choose vps-tokyo / beta / beta-feat: terminal opens in that core's worktree and main area follows.
    await spaceRow(group(spaces, 0), "alpha").click();
    await expect(window).toHaveURL((url) => url.pathname === localPath, { timeout: 20_000 });
    await expect(window.locator('[data-slot="pane-card"]').first()).toContainText("alpha-agent", {
      timeout: 30_000,
    });
    const localTerminals = local.terminals();
    await newTerminal.click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Where" }).click();
    const remoteTargets = window.getByRole("group", { name: "vps-tokyo" });
    await expect(remoteTargets).toBeVisible({ timeout: 20_000 });
    await remoteTargets.getByRole("menuitemradio", { name: /beta-feat/ }).click();
    const where = dialog.getByRole("button", { name: "Where" });
    await expect(where).toContainText("vps-tokyo");
    await expect(where).toContainText("feat/x");
    // Target is not the Space in the main area: only new tab is available.
    await expect(dialog.getByRole("radio", { name: "Split right" })).toBeDisabled();
    await dialog.getByRole("radio", { name: /shell/ }).click();
    await dialog.getByLabel("Task name").fill("remote-task");
    await window.screenshot({ path: join(evidence, "remote-new-terminal-dialog.png") });
    await dialog.getByRole("button", { name: /Create/ }).click();
    await expect(dialog).toHaveCount(0, { timeout: 30_000 });
    await expect(window).toHaveURL((url) => isOtherComputer(url, localPath), { timeout: 20_000 });
    const task = (await readCoreLayout(remote.core.socket)).value.spaces
      .find(({ id }) => id === "sp-beta")
      ?.tabs.find(({ name }) => name === "remote-task")?.root.children[0]?.content?.terminal;
    expect(task).toMatch(/^t\d+$/);
    expect(remote.core.get(task!).cwd).toBe(join(remote.root, "core", "beta-feat"));
    expect(local.terminals()).toEqual(localTerminals);
    await expect(spaceRow(group(spaces, 1), "beta")).toHaveAttribute("aria-pressed", "true", {
      timeout: 30_000,
    });
    await window.screenshot({ path: join(evidence, "remote-new-terminal.png") });
  });
});
