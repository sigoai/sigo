import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp } from "./core-fixture.ts";
import {
  isolatedCore,
  probeScript,
  blockedAgent,
  space,
  writeSpaces,
  makeRepository,
  spaceRow,
  localWorkbench,
  isOtherComputer,
} from "./cross-computer-fixture.ts";
import { launchDesktop, signInDesktop } from "./desktop-fixture.ts";
import { nativeKey } from "./desktop-keyboard.ts";
import { runHostDaemon, runDevices, runLogin } from "./host-daemon-fixture.ts";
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
    const window = await app.firstWindow({
      timeout: 10_000,
    });
    const spaces = window.locator('[data-slot="sidebar-spaces"]');
    await expect(spaceRow(spaces, "alpha")).toBeVisible({
      timeout: 20_000,
    });
    await expect(spaces.locator('[data-slot="computer-spaces"]')).toHaveCount(1);
    await expect(
      window.getByRole("button", {
        name: "Filter by computer",
      }),
    ).toHaveCount(0);
    await window.screenshot({
      path: join(evidence, "cross-computer-signed-out.png"),
    });

    // The signed-in sidebar starts on This computer. All computers shows both groups with local first.
    await signInDesktop(app, window, service, github);
    await expect(
      window.getByRole("region", {
        name: "Account",
      }),
    ).toContainText("Ada Lovelace");
    await window.goto(new URL("/", window.url()).href);
    const localPath = await localWorkbench(window);
    const filter = window.getByRole("button", { name: "Filter by computer" });
    // The filter is an icon button whose tooltip names the scope (decision 0157).
    await expect(filter).toHaveAttribute("title", "This computer");
    await expect(spaceRow(spaces, "alpha")).toBeVisible();
    await expect(spaces.locator('[data-slot="computer-spaces"]')).toHaveCount(1);
    const palette = window.getByRole("dialog", { name: "Command palette" });
    const paletteSearch = palette.getByRole("combobox");
    const searchScope = palette.getByRole("button", { name: /^Search scope:/ });
    await nativeKey(app, "K", ["meta"]);
    await expect(searchScope).toHaveText("This computer");
    await paletteSearch.fill("alpha");
    await searchScope.focus();
    await window.keyboard.press("ArrowDown");
    await window.getByRole("menuitemradio", { name: "All computers" }).click();
    await expect(paletteSearch).toHaveValue("alpha");
    await expect(paletteSearch).toBeFocused();
    await expect(searchScope).toHaveText("All computers");
    await window.keyboard.press("Escape");
    await window.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);
    await nativeKey(app, "K", ["meta"]);
    await expect(searchScope).toHaveText("This computer");
    await window.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);
    await filter.click();
    await window.getByRole("menuitemradio", { name: "All computers" }).click();
    await expect(spaces.locator('[data-slot="computer-spaces"]')).toHaveCount(2, {
      timeout: 30_000,
    });
    const home = group(spaces, 0);
    const tokyo = group(spaces, 1);
    await expect(tokyo).toHaveAttribute("aria-label", "vps-tokyo");
    await expect(spaceRow(home, "alpha")).toBeVisible();
    await expect(spaceRow(home, "beta")).toHaveCount(0);
    // An online computer's header names its status for screen readers only, and a Space row leaves out its default
    // branch (decision 0149).
    await expect(tokyo.getByText("Online", { exact: true })).toBeAttached({ timeout: 30_000 });
    await expect(spaceRow(tokyo, "beta")).toHaveAttribute("data-branch", "main", {
      timeout: 30_000,
    });
    await expect(spaceRow(tokyo, "beta").locator('[data-slot="space-branch"]')).toHaveCount(0);
    await expect(spaceRow(tokyo, "alpha")).toHaveCount(0);
    // Inbox aggregates agents from both computers: subtitles show each Space name.
    const inbox = window.locator('[data-slot="sidebar-inbox"]');
    const agentRow = (title: string) =>
      inbox.locator('[data-slot="inbox-row"]').filter({
        hasText: title,
      });
    await expect(agentRow("alpha-agent")).toBeVisible({
      timeout: 30_000,
    });
    await expect(agentRow("beta-agent")).toBeVisible({
      timeout: 30_000,
    });
    await expect(agentRow("beta-agent").locator('[data-slot="inbox-space"]')).toHaveText("beta");
    await expect(agentRow("alpha-agent").locator('[data-slot="inbox-space"]')).toHaveText("alpha");
    // Decision 0063: no bottom status bar; both computers show Online dots in the sidebar Spaces list.
    await expect(
      window.getByRole("contentinfo", {
        name: "Status bar",
      }),
    ).toHaveCount(0);
    await expect(
      spaces.locator('[data-slot="computer-spaces"]').getByText("Online", { exact: true }),
    ).toHaveCount(2, {
      timeout: 30_000,
    });
    await window.screenshot({
      path: join(evidence, "cross-computer-all.png"),
    });

    // Filter to vps-tokyo: Inbox and Spaces show only that computer, and Cmd+K starts in the same scope.
    await expect(filter).toHaveAttribute("title", "All computers");
    await filter.click();
    await window
      .getByRole("menuitemradio", {
        name: "vps-tokyo",
      })
      .click();
    await expect(filter).toHaveAttribute("title", "vps-tokyo");
    await expect(spaces.locator('[data-slot="computer-spaces"]')).toHaveCount(1);
    await expect(spaceRow(spaces, "beta")).toBeVisible();
    await expect(spaceRow(spaces, "alpha")).toHaveCount(0);
    await expect(agentRow("beta-agent")).toBeVisible();
    await expect(agentRow("alpha-agent")).toHaveCount(0);
    await window.screenshot({
      path: join(evidence, "cross-computer-filtered.png"),
    });
    // Root search is Cmd+K (SIGO-738).
    await nativeKey(app, "K", ["meta"]);
    await expect(searchScope).toHaveText("vps-tokyo");
    await paletteSearch.fill("beta");
    await expect(palette.getByRole("option").first()).toContainText("beta");
    await paletteSearch.fill("alpha");
    const alphaSpace = palette.locator('[data-kind="space"]').filter({ hasText: "alpha" });
    await expect(alphaSpace).toHaveCount(0);
    await searchScope.click();
    await window.getByRole("menuitemradio", { name: "All computers" }).click();
    await expect(paletteSearch).toHaveValue("alpha");
    await expect(paletteSearch).toBeFocused();
    await expect(searchScope).toHaveText("All computers");
    await expect(
      palette
        .getByRole("option", {
          name: /^alpha\b/,
        })
        .first(),
    ).toBeVisible();
    await expect(alphaSpace).toHaveCount(1);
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
    const betaActions = palette.getByRole("region", {
      name: /^Actions for /,
    });
    await expect(betaActions.getByRole("option")).toHaveText([/^Open↵$/, /^Add to Favorites/]);
    await window.keyboard.press("Escape");
    await expect(betaActions).toHaveCount(0);
    // Esc clears the query first, then closes (ADR-0065).
    await window.keyboard.press("Escape");
    await window.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);
    // Filter persists per device: stays vps-tokyo after reload.
    await window.reload();
    await expect(
      window.getByRole("button", {
        name: "Filter by computer",
      }),
    ).toHaveAttribute("title", "vps-tokyo", {
      timeout: 20_000,
    });
    await window
      .getByRole("button", {
        name: "Filter by computer",
      })
      .click();
    await window
      .getByRole("menuitemradio", {
        name: "All computers",
      })
      .click();
    await expect(spaces.locator('[data-slot="computer-spaces"]')).toHaveCount(2, {
      timeout: 20_000,
    });

    // SIGO-118 A2: cross-computer jumps swap only the main area without remounting the sidebar. Collapse Spaces, then click the Inbox Next button to jump to the Needs-you terminal on the other computer:
    // focus goes to the pane and Spaces stays collapsed; then collapse Inbox and go back to local, and Inbox stays collapsed.
    await spaces
      .getByRole("button", {
        name: /^Spaces/,
      })
      .click();
    await expect(spaces).toHaveAttribute("data-state", "closed");
    const remoteTerminal = (url: URL) => isOtherComputer(url, localPath);
    // Begin with the local terminal focused, so Next visits the remote entry.
    await window
      .getByRole("region", {
        name: "alpha-agent terminal",
      })
      .locator("textarea")
      .focus();
    await window.locator('[data-slot="inbox-next-button"]').click();
    await expect(window).toHaveURL(remoteTerminal, {
      timeout: 20_000,
    });
    await expect(
      window
        .getByRole("region", {
          name: "beta-agent terminal",
        })
        .locator("textarea"),
    ).toBeFocused();
    await expect(spaces).toHaveAttribute("data-state", "closed");
    await inbox
      .getByRole("button", {
        name: /^Inbox/,
      })
      .click();
    await expect(inbox).toHaveAttribute("data-state", "closed");
    await window.goBack();
    await expect(window).toHaveURL((url) => !remoteTerminal(url), {
      timeout: 20_000,
    });
    await expect(inbox).toHaveAttribute("data-state", "closed");
    await inbox
      .getByRole("button", {
        name: /^Inbox/,
      })
      .click();
    await spaces
      .getByRole("button", {
        name: /^Spaces/,
      })
      .click();
    await expect(spaces).toHaveAttribute("data-state", "open");
    await window.goto(new URL(localPath, window.url()).href);
    await expect(spaces.locator('[data-slot="computer-spaces"]')).toHaveCount(2, {
      timeout: 30_000,
    });

    // Open the remote terminal from Inbox: main area enters that computer's beta Space and gives input focus to the target pane.
    await agentRow("beta-agent").click();
    await expect(window).toHaveURL(
      (url) => isOtherComputer(url, localPath) && url.searchParams.has("space"),
      {
        timeout: 20_000,
      },
    );
    const pane = window.getByRole("region", {
      name: "beta-agent terminal",
    });
    await expect(pane).toBeVisible({
      timeout: 30_000,
    });
    await expect(pane.locator(".terminal-viewport textarea")).toBeFocused();
    await expect(spaceRow(group(spaces, 1), "beta")).toHaveAttribute("aria-pressed", "true");
    await expect(agentRow("beta-agent")).toHaveAttribute("aria-current", "true");
    await expect(agentRow("alpha-agent")).not.toHaveAttribute("aria-current");
    // Remote pane header shows that computer's beta main worktree.
    await expect(pane).toContainText("beta · main", {
      timeout: 30_000,
    });

    // The remote Computer goes offline while its Spaces and last Terminal frame stay visible.
    await hostDaemon?.stop();
    await expect(group(spaces, 1)).toHaveAttribute("data-status", "offline", {
      timeout: 45_000,
    });
    await expect(spaceRow(group(spaces, 1), "beta")).toBeVisible();
    const transport = window.locator(
      '[data-slot="workbench-connection-banner"][data-scope="client_transport"]',
    );
    await expect(transport).toBeVisible({
      timeout: 45_000,
    });
    await expect(transport).toHaveText(/^Reconnecting/u);
    await expect(pane.locator("canvas")).toHaveCount(1);
    await expect(window.locator('[data-slot="pane-lost-bar"]')).toHaveCount(0);
    // Only the local computer remains online in the sidebar.
    await expect(
      spaces.locator('[data-slot="computer-spaces"]').getByText("Online", { exact: true }),
    ).toHaveCount(1);
    await window.screenshot({
      path: join(evidence, "cross-computer-offline.png"),
    });

    // SIGO-736: the offline computer's last authorized snapshot stays searchable and says Offline; a Command that
    // needs that computer online is disabled with its reason.
    await window
      .getByRole("button", {
        name: "Filter by computer",
      })
      .click();
    await window
      .getByRole("menuitemradio", {
        name: "vps-tokyo",
      })
      .click();
    await window
      .getByRole("complementary", {
        name: "Sidebar",
      })
      .getByRole("button", {
        name: "Jump to terminal or Space",
      })
      .click();
    const offlinePalette = window.getByRole("dialog", {
      name: "Command palette",
    });
    const offlineSearch = offlinePalette.getByRole("combobox");
    await offlineSearch.fill("beta");
    const betaSpace = offlinePalette.locator('[data-kind="space"]').filter({
      hasText: "beta",
    });
    await expect(betaSpace).toContainText("vps-tokyo · Offline");
    await expect(betaSpace).toContainText("Space");
    await offlineSearch.fill("New Space");
    const newSpace = offlinePalette.getByRole("option", {
      name: /^New Space/,
    });
    await expect(newSpace).toHaveAttribute("aria-disabled", "true");
    await expect(newSpace).toContainText("Computer offline");
    await window.screenshot({
      path: join(evidence, "cross-computer-offline-palette.png"),
    });
    // Esc clears the query first, then closes (ADR-0065).
    await window.keyboard.press("Escape");
    await window.keyboard.press("Escape");
  });
});
