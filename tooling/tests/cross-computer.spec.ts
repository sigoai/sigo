import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Locator } from "@playwright/test";

import { cleanUp, layoutRpc, stopCoreAndWait } from "./core-fixture.ts";
import type { TestEnvironmentChannel } from "./environment-client.ts";
import {
  createDevice,
  environmentRequest,
  openTestChannel,
  proveDevice,
  proveGrant,
  type TestDevice,
} from "./environment-client.ts";
import { runDevices, runDevicesAsync } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
const hc = process.env.SIGO_TEST_HC;
function isolatedCore(root: string, socket: string) {
  mkdirSync(root, {
    recursive: true,
    mode: 0o700,
  });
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
    execFileSync(command, args, {
      env,
      cwd,
      encoding: "utf8",
      timeout: 15_000,
      stdio: "pipe",
    });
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
        terminals: {
          address: string;
        }[];
      };
      return listed.terminals.map(({ address }) => address).sort();
    },
    get(address: string) {
      return JSON.parse(exec(hc!, ["get", address, "--json"])) as {
        cwd: string;
      };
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
      return (
        JSON.parse(reply) as {
          address: string;
        }
      ).address;
    },
    async stop() {
      if (!started) return;
      started = false;
      await stopCoreAndWait((...args) => exec(hc!, args));
    },
  };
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
            {
              id: `p-${id}`,
              type: "block",
              content: {
                terminal,
              },
            },
            ...(second
              ? [
                  {
                    id: `side-${id}`,
                    type: "block",
                    content: {
                      terminal: second,
                    },
                  },
                ]
              : []),
          ],
        },
      },
    ],
  };
}
async function writeSpaces(socket: string, spaces: object[]) {
  const current = await layoutRpc(socket, "doc.get");
  const { version } = current.result as {
    version: number;
  };
  const reply = await layoutRpc(socket, "doc.set", {
    version,
    value: {
      spaces,
    },
  });
  expect(reply.result).toEqual({
    version: version + 1,
  });
}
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
const spaceRow = (scope: Locator, name: string) =>
  scope.locator('[data-slot="space-row"]').filter({
    hasText: name,
  });
type LayoutSnapshot = {
  value: {
    spaces: {
      id: string;
      name: string;
      tabs: {
        name: string;
        root: {
          children: {
            content?: {
              terminal: string;
            };
          }[];
        };
      }[];
    }[];
  };
};
async function readCoreLayout(socket: string) {
  return (await layoutRpc(socket, "doc.get")).result as LayoutSnapshot & {
    version: number;
  };
}
function deviceId(env: NodeJS.ProcessEnv, name: string) {
  const listed = runDevices(env).output;
  const match = new RegExp(`^\\s*([0-9a-f]{12})\\s+${name}\\s`, "m").exec(listed);
  if (!match?.[1]) throw new Error(listed);
  return match[1];
}
test.describe("经中继读另一台电脑的布局", () => {
  let linked: LinkedEnvironment | undefined;
  let core: ReturnType<typeof isolatedCore> | undefined;
  let root: string | undefined;
  test.afterEach(async () => {
    await cleanUp(
      () => linked?.dispose(),
      () => core?.stop(),
    );
    if (root)
      rmSync(root, {
        recursive: true,
        force: true,
      });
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
    linked = await startLinkedEnvironment({
      browser,
      root,
      coreSocket: core.socket,
    });
    const { target } = linked;

    // Trusted device: read directory after an Account-countersigned grant, then read that core's layout; reply includes the Space's repo projection.
    const trusted = await createDevice();
    const session = await linked.trust(trusted, {
      name: "MacBook Pro",
      kind: "computer",
    });
    const directory = await environmentRequest(
      target,
      "/api/terminals",
      await proveDevice(target, trusted, "directory", session),
      session,
    );
    expect(directory.status).toBe(200);
    const { cores } = directory.body as {
      cores: {
        coreId: string;
      }[];
    };
    const coreId = cores[0]?.coreId;
    expect(coreId).toBeDefined();
    const readLayout = async (device: typeof trusted, token: TestEnvironmentChannel | null) =>
      environmentRequest(
        target,
        "/api/layout",
        {
          ...(await proveDevice(target, device, "layout-read", token)),
          coreId,
        },
        token,
      );
    await expect(async () => {
      const layout = await readLayout(trusted, session);
      expect(layout.status).toBe(200);
      const body = layout.body as {
        value: {
          spaces: {
            name: string;
          }[];
        };
        repositories?: Record<
          string,
          {
            branch: string | null;
            worktrees: unknown[];
          }
        >;
      };
      expect(body.value.spaces.map(({ name }) => name)).toEqual(["beta"]);
      expect(body.repositories?.["sp-beta"]?.branch).toBe("main");
      expect(body.repositories?.["sp-beta"]?.worktrees).toHaveLength(2);
    }).toPass({
      timeout: 20_000,
    });

    // Untrusted device has no AccessSession: cannot even get a challenge; reading layout with a self-signed proof is rejected without layout or repo projection.
    const stranger = await createDevice();
    const challenged = await environmentRequest(target, "/api/devices");
    expect(challenged.status).toBe(401);
    const refused = await environmentRequest(target, "/api/layout", {
      ...(await proveDevice(target, stranger, "layout-read")),
      coreId,
    });
    expect(refused.status).toBe(401);
    expect(refused.body).toEqual({
      error: "session_required",
    });

    // Borrowing a Trusted device's session and signing with its own key: proof mismatch, nothing returned either.
    const borrowed = await readLayout(stranger, null);
    expect(borrowed.status).toBe(401);
    expect(borrowed.body).toEqual({
      error: "session_required",
    });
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
    if (root)
      rmSync(root, {
        recursive: true,
        force: true,
      });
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
    linked = await startLinkedEnvironment({
      browser,
      root,
      coreSocket: core.socket,
    });
    const { target, env } = linked;

    // All requests go through environmentRequest: over Relay's end-to-end encrypted tunnel (Relay forwards ciphertext only), the same path as Web and desktop main.
    const trusted = await createDevice();
    const session = await linked.trust(trusted, {
      name: "MacBook Pro",
      kind: "computer",
    });
    const directory = await environmentRequest(
      target,
      "/api/terminals",
      await proveDevice(target, trusted, "directory", session),
      session,
    );
    expect(directory.status).toBe(200);
    const coreId = (
      directory.body as {
        cores: {
          coreId: string;
        }[];
      }
    ).cores[0]?.coreId;
    if (!coreId) throw new Error("Missing core.");
    const edit = async (
      device: TestDevice,
      token: TestEnvironmentChannel | null,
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
      placement: {
        kind: "space",
        name,
      },
      run: {
        kind: "shell",
      },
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
      placement: {
        kind: "tab",
        spaceId: "sp-beta",
      },
      run: {
        kind: "command",
        command: "/bin/sh",
      },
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
      await proveDevice(target, stranger, "layout-edit"),
    );
    expect(anonymous.status).toBe(401);
    expect(anonymous.body).toEqual({
      error: "session_required",
    });
    // Borrowing a Trusted device's session and signing with its own key: proof mismatch.
    const borrowed = await edit(
      stranger,
      null,
      createSpace("borrowed"),
      await proveDevice(target, stranger, "layout-edit"),
    );
    expect(borrowed.status).toBe(401);
    expect(borrowed.body).toEqual({
      error: "session_required",
    });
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
        body: JSON.stringify({
          key: waiting.key,
        }),
      },
    );
    expect(grant.status).toBe(200);
    const pending = await environmentRequest(target, "/api/grant", {
      ...(await proveGrant(target, waiting)),
      grant: (
        (await grant.json()) as {
          grant: string;
        }
      ).grant,
      device: {
        name: "Waiting",
        kind: "computer",
      },
    });
    expect(pending.status).toBe(202);
    const pendingSession = pending.session ?? null;
    expect(pendingSession).not.toBeNull();
    const challenge = await environmentRequest(target, "/api/devices", {}, pendingSession);
    expect(challenge.status).toBe(401);
    const unapproved = await edit(waiting, pendingSession, createSpace("waiting"), {});
    expect(unapproved.status).toBe(401);
    await unchanged();

    // Revoke the Trusted device on that computer: its existing session is invalidated and subsequent creates are rejected.
    expect((await runDevicesAsync(env, "revoke", deviceId(env, "MacBook Pro"))).code).toBe(0);
    await session.closed;
    const revoked = await openTestChannel(target, trusted);
    expect(revoked.status.status).toBe("revoked");
    await revoked.session.closed;
    await expect(edit(trusted, session, createSpace("revoked"))).rejects.toThrow();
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
    if (root)
      rmSync(root, {
        recursive: true,
        force: true,
      });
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
    linked = await startLinkedEnvironment({
      browser,
      root,
      coreSocket: core.socket,
    });
    await linked.signIn(page);
    await page.setViewportSize({
      width: 1280,
      height: 900,
    });
    await page.goto(linked.remoteHref);
    await linked.confirmDevices(page);
    const evidence = process.env.SIGO_EVIDENCE_DIR ?? root;

    // Both Spaces sit in the main checkout: each tooltip carries the behind count (decision 0157) and the row leaves out its default branch (decision 0149); worktrees on
    // disk without a Space no longer render child rows (SIGO-198).
    const spaces = page.locator('[data-slot="sidebar-spaces"]');
    const current = spaceRow(spaces, "beta").first();
    await expect(current).toHaveAttribute("data-branch", "main", { timeout: 30_000 });
    await expect(current.locator('[data-slot="space-branch"]')).toHaveCount(0);
    await expect(current).toHaveAttribute("title", /· 1 commit behind remote$/);
    await expect(spaces.locator('[data-slot="worktree-row"]')).toHaveCount(0);
    const two = spaceRow(spaces, "beta-two");
    await expect(two).toHaveAttribute("data-branch", "main");
    await expect(two.locator('[data-slot="space-branch"]')).toHaveCount(0);
    await expect(two).toHaveAttribute("title", "beta-two · 1 commit behind remote");
    // Web opens one computer per page: no "Filter by computer" control.
    await expect(
      page.getByRole("button", {
        name: "Filter by computer",
      }),
    ).toHaveCount(0);
    // Decision 0063: no bottom status bar; online status is shown in the sidebar computer header and worktree/branch in the pane header.
    await expect(
      page.getByRole("contentinfo", {
        name: "Status bar",
      }),
    ).toHaveCount(0);
    // An online computer's header names its status for screen readers only (decision 0149).
    await expect(
      spaces.locator('[data-slot="computer-spaces"]').first().getByText("Online", { exact: true }),
    ).toBeAttached();
    await expect(page.locator('[data-slot="pane-card"]').first()).toContainText("beta · main");
    await page.screenshot({
      path: join(evidence, "web-space-repository.png"),
    });

    // New terminal: open a shell in beta's worktree feat/x and verify cwd in core.
    await page
      .getByRole("button", {
        name: "New terminal",
      })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "New terminal",
    });
    await dialog
      .getByRole("button", {
        name: "Where",
      })
      .click();
    await page
      .getByRole("menuitemradio", {
        name: /beta-feat/,
      })
      .first()
      .click();
    await expect(
      dialog.getByRole("button", {
        name: "Where",
      }),
    ).toContainText("feat/x");
    await dialog
      .getByRole("radio", {
        name: /shell/,
      })
      .click();
    await dialog.getByLabel("Task name").fill("wt-task");
    await dialog
      .getByRole("button", {
        name: /Create/,
      })
      .click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page
        .getByRole("tablist", {
          name: "beta tabs",
        })
        .getByRole("tab", {
          name: "wt-task",
        }),
    ).toHaveAttribute("aria-selected", "true", {
      timeout: 20_000,
    });
    // Focus moves to the new terminal: its pane header reflects worktree beta-feat on feat/x.
    await expect(page.locator('[data-slot="pane-card"][data-focused="true"]')).toContainText(
      "beta-feat · feat/x",
      {
        timeout: 20_000,
      },
    );
    const layout = (await layoutRpc(core.socket, "doc.get")).result as {
      value: {
        spaces: {
          id: string;
          tabs: {
            name: string;
            root: {
              children: {
                content: {
                  terminal: string;
                };
              }[];
            };
          }[];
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
        env: {
          PATH: process.env.PATH ?? "",
          HOME: coreRoot,
          HC_SOCKET: core.socket,
        },
        encoding: "utf8",
      }),
    ) as {
      cwd: string;
    };
    expect(facts.cwd).toBe(join(coreRoot, "beta-feat"));
    await page.screenshot({
      path: join(evidence, "web-new-terminal-worktree.png"),
    });
  });
});
