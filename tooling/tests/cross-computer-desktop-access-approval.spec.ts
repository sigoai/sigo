import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp, readProbe } from "./core-fixture.ts";
import {
  isolatedCore,
  probeScript,
  blockedAgent,
  space,
  writeSpaces,
  makeRepository,
  spaceRow,
  localWorkbench,
  readCoreLayout,
  isOtherComputer,
} from "./cross-computer-fixture.ts";
import { launchDesktop, showAllDesktopComputers, signInDesktop } from "./desktop-fixture.ts";
import { runHostDaemon, runDevices, runDevicesAsync, runLogin } from "./host-daemon-fixture.ts";
import { type LocalEnvironment } from "./local-environment.ts";

const hc = process.env.SIGO_TEST_HC;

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
    if (root)
      rmSync(root, {
        recursive: true,
        force: true,
      });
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
    options: {
      approval?: boolean;
      probes?: boolean;
      tabHistory?: boolean;
      shell?: boolean;
    } = {},
  ) {
    root = realpathSync(mkdtempSync("/tmp/sigo-cross-desktop-"));
    const evidence = process.env.SIGO_EVIDENCE_DIR ?? root;
    const localRoot = join(root, "local");
    mkdirSync(join(localRoot, "herdr-core"), {
      recursive: true,
      mode: 0o700,
    });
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
      alpha.tabs.push({
        ...space("alpha-second", "alpha", side).tabs[0]!,
        name: "第二标签",
      });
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
    site = await startAccountSite({
      github,
    });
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
    await page
      .getByRole("button", {
        name: "Continue with GitHub",
      })
      .click();
    await page
      .getByRole("button", {
        name: "Confirm sign-in",
      })
      .click();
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
      remote: {
        core: remoteCore,
        root: remoteRoot,
        repo,
        env,
      },
      service,
      github,
      evidence,
    };
  }

  /**
   * Hold the remote computer's data channel (relay tunnel material) until the page actually opens it.
   * Once released, frames arrive over the real Relay from the isolated PTY.
   * A remote computer's workbench area mounts on first open (ADR-0028 persistent mount), so the first click always waits for the first screen.
   */

  /** Status of one terminal in the remote computer mount policy (test-build hook `sigoRemoteMounts`). */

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
    const window = await app.firstWindow({
      timeout: 10_000,
    });
    const spaces = window.locator('[data-slot="sidebar-spaces"]');
    await expect(spaceRow(spaces, "alpha")).toBeVisible({
      timeout: 20_000,
    });
    await signInDesktop(app, window, service, github);
    await window.goto(new URL("/", window.url()).href);
    await showAllDesktopComputers(window);
    const tokyo = group(spaces, 1);
    const dot = tokyo.locator('[data-slot="status-dot"]').first();
    await expect(dot).toHaveAttribute("title", "Online", {
      timeout: 45_000,
    });

    // Online dot may light up first from the Account list's online status: wait until desktop actually connects via Relay (reads that computer's Spaces and appears in devices list).
    await expect(spaceRow(tokyo, "beta")).toBeVisible({
      timeout: 45_000,
    });
    const listedDevice = () => /^\s+([0-9a-f]{12})\s/m.exec(runDevices(remote.env).output)?.[1];
    await expect
      .poll(listedDevice, {
        timeout: 30_000,
      })
      .toBeDefined();
    // That computer revokes this device: next directory read is rejected, group header shows "Unable to access" with "Retry".
    const desktopDevice = listedDevice();
    expect(desktopDevice).toBeDefined();
    expect((await runDevicesAsync(remote.env, "revoke", desktopDevice!)).code).toBe(0);
    await expect(dot).toHaveAttribute("title", "Unable to access", {
      timeout: 45_000,
    });
    const refused = tokyo.locator('[data-slot="computer-refused"]');
    await expect(refused).toContainText("This computer refused access");
    await window.screenshot({
      path: join(evidence, "remote-refused.png"),
    });

    // That computer restores this device: after rejection, the header stops polling on its own and stays "Unable to access" (does not auto-recover on the 10s poll)...
    expect((await runDevicesAsync(remote.env, "restore", desktopDevice!)).code).toBe(0);
    await window.waitForTimeout(12_000);
    await expect(dot).toHaveAttribute("title", "Unable to access");
    // ...clicking "Retry" re-reads the directory, reconnects, and returns to Online.
    await refused
      .getByRole("button", {
        name: "Retry",
      })
      .click();
    await expect(dot).toHaveAttribute("title", "Online", {
      timeout: 30_000,
    });
    await expect(refused).toHaveCount(0);
    await expect(spaceRow(tokyo, "beta")).toBeVisible({
      timeout: 30_000,
    });
    await window.screenshot({
      path: join(evidence, "remote-retried.png"),
    });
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
    mkdirSync(dirname(legacy), {
      recursive: true,
    });
    writeFileSync(legacy, "legacy device keys");
    app = await launchDesktop(localRoot, service.origin);
    const window = await app.firstWindow({
      timeout: 10_000,
    });
    const spaces = window.locator('[data-slot="sidebar-spaces"]');
    await expect(spaceRow(spaces, "alpha")).toBeVisible({
      timeout: 20_000,
    });
    expect(existsSync(legacy)).toBe(false);
    // No devices exist on that computer yet.
    expect(runDevices(remote.env).output).toContain("No devices can access this computer yet");

    // Signing in loads the other Computer's Spaces through the Secure channel.
    await signInDesktop(app, window, service, github);
    await window.goto(new URL("/", window.url()).href);
    await showAllDesktopComputers(window);
    const tokyo = group(spaces, 1);
    await expect(tokyo.locator('[data-slot="status-dot"]').first()).toHaveAttribute(
      "title",
      "Online",
      {
        timeout: 45_000,
      },
    );
    await expect(spaceRow(tokyo, "beta")).toBeVisible({
      timeout: 30_000,
    });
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
      .filter({
        hasText: "beta-agent",
      })
      .first();
    await expect(betaRow).toHaveAttribute("href", /\/terminals\//, {
      timeout: 30_000,
    });
    const betaHref = await betaRow.getAttribute("href");
    const match = /\/computers\/([^/]+)\/terminals\/([^/]+)\//.exec(betaHref ?? "");
    const [, remoteId, coreId] = match ?? [];
    expect(remoteId, betaHref ?? "").toBeDefined();
    expect(coreId, betaHref ?? "").toBeDefined();
    await window.goto(
      new URL(`/computers/${remoteId}/terminals/${coreId}/${probeAddress}`, window.url()).href,
    );
    const probePeek = window.getByRole("dialog", {
      name: "remote-probe peek",
    });
    await expect(probePeek.getByText("Observing · type to take control")).toBeVisible({
      timeout: 30_000,
    });
    await expect(probePeek.locator("textarea")).toBeFocused();
    await expect
      .poll(async () => (await readProbe(probeSocket)).keys, {
        timeout: 20_000,
      })
      .toBe("");
    await window.keyboard.type("B");
    await expect
      .poll(async () => (await readProbe(probeSocket)).keys, {
        timeout: 20_000,
      })
      .toBe("42");
    await window.screenshot({
      path: join(evidence, "cross-computer-upgrade.png"),
    });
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
    const window = await app.firstWindow({
      timeout: 10_000,
    });
    const spaces = window.locator('[data-slot="sidebar-spaces"]');
    await expect(spaceRow(spaces, "alpha")).toBeVisible({
      timeout: 20_000,
    });
    await signInDesktop(app, window, service, github);
    await window.goto(new URL("/", window.url()).href);
    await showAllDesktopComputers(window);
    const localPath = await localWorkbench(window);
    await expect(spaces.locator('[data-slot="computer-spaces"]')).toHaveCount(2, {
      timeout: 30_000,
    });
    const home = group(spaces, 0);
    const tokyo = group(spaces, 1);
    const create = (computer: Locator) =>
      computer.getByRole("button", {
        name: "New Space on this computer",
      });

    // That computer has "Require approval for new devices" enabled: group header shows amber pending dot and verification code, without `+`; absent from New terminal destinations too.
    await expect(tokyo.locator('[data-slot="status-dot"]').first()).toHaveAttribute(
      "title",
      "Waiting for approval on this computer",
      {
        timeout: 30_000,
      },
    );
    const approval = tokyo.locator('[data-slot="computer-approval"]');
    await expect(approval).toContainText(/Verification code [0-9A-Z]{4}-[0-9A-Z]{4}/);
    await expect(create(home)).toBeVisible();
    await expect(create(tokyo)).toHaveCount(0);
    await window.screenshot({
      path: join(evidence, "remote-create-approval.png"),
    });
    const newTerminal = window.getByRole("button", {
      name: "New terminal",
      exact: true,
    });
    await newTerminal.click();
    const dialog = window.getByRole("dialog", {
      name: "New terminal",
    });
    await expect(dialog).toBeVisible();
    await dialog
      .getByRole("button", {
        name: "Where",
      })
      .click();
    await expect(
      window
        .getByRole("menuitemradio", {
          name: /alpha|Home directory/,
        })
        .first(),
    ).toBeVisible();
    await expect(
      window.getByRole("group", {
        name: "vps-tokyo",
      }),
    ).toHaveCount(0);
    await window.keyboard.press("Escape");
    await dialog
      .getByRole("button", {
        name: "Cancel",
      })
      .click();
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
        {
          message: "The remote approval must match the verification code shown by Desktop.",
        },
      )
      .toBeDefined();
    if (!pending) throw new Error("Missing matching remote approval.");
    const approved = await runDevicesAsync(remote.env, "approve", pending);
    expect(approved.code, approved.output).toBe(0);
    await expect(tokyo.locator('[data-slot="status-dot"]').first()).toHaveAttribute(
      "title",
      "Online",
      {
        timeout: 45_000,
      },
    );
    await expect(create(tokyo)).toBeVisible({
      timeout: 30_000,
    });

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
      {
        timeout: 20_000,
      },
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
    await group(spaces, 1).locator('[data-slot="space-row"][aria-pressed="true"]').click({
      button: "right",
    });
    await window
      .getByRole("menuitem", {
        name: "Rename Space",
      })
      .click();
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
    await window.screenshot({
      path: join(evidence, "remote-create-space.png"),
    });

    // Return to local alpha, open New terminal, choose vps-tokyo / beta / beta-feat: terminal opens in that core's worktree and main area follows.
    await spaceRow(group(spaces, 0), "alpha").click();
    await expect(window).toHaveURL((url) => url.pathname === localPath, {
      timeout: 20_000,
    });
    await expect(window.locator('[data-slot="pane-card"]').first()).toContainText("alpha-agent", {
      timeout: 30_000,
    });
    const localTerminals = local.terminals();
    await newTerminal.click();
    await expect(dialog).toBeVisible();
    await dialog
      .getByRole("button", {
        name: "Where",
      })
      .click();
    const remoteTargets = window.getByRole("group", {
      name: "vps-tokyo",
    });
    await expect(remoteTargets).toBeVisible({
      timeout: 20_000,
    });
    await remoteTargets
      .getByRole("menuitemradio", {
        name: /beta-feat/,
      })
      .click();
    const where = dialog.getByRole("button", {
      name: "Where",
    });
    await expect(where).toContainText("vps-tokyo");
    await expect(where).toContainText("feat/x");
    // Target is not the Space in the main area: only new tab is available.
    await expect(
      dialog.getByRole("radio", {
        name: "Split right",
      }),
    ).toBeDisabled();
    await dialog
      .getByRole("radio", {
        name: /shell/,
      })
      .click();
    await dialog.getByLabel("Task name").fill("remote-task");
    await window.screenshot({
      path: join(evidence, "remote-new-terminal-dialog.png"),
    });
    await dialog
      .getByRole("button", {
        name: /Create/,
      })
      .click();
    await expect(dialog).toHaveCount(0, {
      timeout: 30_000,
    });
    await expect(window).toHaveURL((url) => isOtherComputer(url, localPath), {
      timeout: 20_000,
    });
    const task = (await readCoreLayout(remote.core.socket)).value.spaces
      .find(({ id }) => id === "sp-beta")
      ?.tabs.find(({ name }) => name === "remote-task")?.root.children[0]?.content?.terminal;
    expect(task).toMatch(/^t\d+$/);
    expect(remote.core.get(task!).cwd).toBe(join(remote.root, "core", "beta-feat"));
    expect(local.terminals()).toEqual(localTerminals);
    await expect(spaceRow(group(spaces, 1), "beta")).toHaveAttribute("aria-pressed", "true", {
      timeout: 30_000,
    });
    await window.screenshot({
      path: join(evidence, "remote-new-terminal.png"),
    });
  });
});
