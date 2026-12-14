// Cross-computer desktop fixture: two linked computers, Relay channel gates, and cleanup.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";
import type { ChannelGate } from "./channel-gate.ts";
import { cleanUp, layoutRpc, stopCoreAndWait } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { runDevices, runHostDaemon, runLogin } from "./host-daemon-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

const hc = process.env.SIGO_TEST_HC;
export const probeScript = fileURLToPath(
  new URL("../../docs/prototypes/dual-viewer/probe.py", import.meta.url),
);

/** Isolated core: temporary HOME/XDG and explicit socket; `run` starts a background terminal and returns its address. */
export function isolatedCore(root: string, socket: string) {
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
export function blockedAgent() {
  return [
    "/bin/sh",
    "-c",
    "printf '\\033]7501;state=blocked:kind=question\\033\\\\'; exec sleep 600",
  ];
}

export function space(id: string, name: string, terminal: string, second?: string) {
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

export async function writeSpaces(socket: string, spaces: object[]) {
  const current = await layoutRpc(socket, "doc.get");
  const { version } = current.result as { version: number };
  const reply = await layoutRpc(socket, "doc.set", { version, value: { spaces } });
  expect(reply.result).toEqual({ version: version + 1 });
}

/** A repository with an upstream: main worktree on main, plus one additional worktree. */
export function makeRepository(core: ReturnType<typeof isolatedCore>, root: string, name: string) {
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
export async function localWorkbench(window: Page) {
  await expect(window).toHaveURL(/\/computers\/[0-9a-f-]{36}(\?|$)/, { timeout: 20_000 });
  return new URL(window.url()).pathname;
}

/** Main area switched to another computer under the Account: same URL structure, but a non-local Environment id. */
export function isOtherComputer(url: URL, localPath: string) {
  return /^\/computers\/[0-9a-f-]{36}$/.test(url.pathname) && url.pathname !== localPath;
}

export const spaceRow = (scope: Locator, name: string) =>
  scope.locator('[data-slot="space-row"]').filter({ hasText: name });

export function createDesktopComputersFixture() {
  let site: AccountSite | undefined;
  let root: string | undefined;
  let app: ElectronApplication | undefined;
  let hostDaemon: ReturnType<typeof runHostDaemon> | undefined;
  let browserLocal: LocalEnvironment | undefined;
  const cores: ReturnType<typeof isolatedCore>[] = [];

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

  async function launchApp(localRoot: string, service: URL) {
    app = await launchDesktop(localRoot, service);
    return app;
  }

  async function stopHostDaemon() {
    await hostDaemon?.stop();
  }

  async function restartHostDaemon(env: NodeJS.ProcessEnv) {
    await hostDaemon?.stop();
    hostDaemon = runHostDaemon(env);
    await hostDaemon.origin;
  }

  const cleanupAll = async () => {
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
  };

  return {
    twoComputers,
    openBrowser,
    holdRemoteLink,
    remoteMounts,
    group,
    launchApp,
    stopHostDaemon,
    restartHostDaemon,
    get app() {
      return app;
    },
    get hostDaemonOutput() {
      return hostDaemon?.output() ?? "";
    },
    cleanup: cleanupAll,
  };
}

export type LayoutSnapshot = {
  value: {
    spaces: {
      id: string;
      name: string;
      tabs: { name: string; root: { children: { content?: { terminal: string } }[] } }[];
    }[];
  };
};

export async function readCoreLayout(socket: string) {
  return (await layoutRpc(socket, "doc.get")).result as LayoutSnapshot & { version: number };
}

/** Short device id in the `sigo devices` list for a device name. */
export function deviceId(env: NodeJS.ProcessEnv, name: string) {
  const listed = runDevices(env).output;
  const match = new RegExp(`^\\s*([0-9a-f]{12})\\s+${name}\\s`, "m").exec(listed);
  if (!match?.[1]) throw new Error(listed);
  return match[1];
}
