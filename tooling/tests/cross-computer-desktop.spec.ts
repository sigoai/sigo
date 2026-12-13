import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { expect, test, type Locator } from "@playwright/test";

import { readProbe } from "./core-fixture.ts";
import {
  createDesktopComputersFixture,
  isOtherComputer,
  localWorkbench,
  probeScript,
  readCoreLayout,
  spaceRow,
} from "./cross-computer-fixture.ts";
import { signInDesktop } from "./desktop-fixture.ts";
import { nativeKey } from "./desktop-keyboard.ts";
import { runDevices, runDevicesAsync } from "./host-daemon-fixture.ts";

const hc = process.env.SIGO_TEST_HC;
const fixture = createDesktopComputersFixture();

test.describe("桌面汇总账号下的电脑", () => {
  test.afterEach(() => fixture.cleanup());

  test("两台电脑挂同一账号：侧栏两组各自的 Space、分支和 Inbox，筛选只看一台，远端掉线显示离线点 @desktop", async ({
    page,
  }) => {
    test.skip(
      process.env.SIGO_TEST_DESKTOP !== "1" || !hc,
      "需要可运行 Electron 的图形会话及隔离测试用的 hc。",
    );
    test.setTimeout(240_000);
    const { localRoot, service, github, evidence } = await fixture.twoComputers(page);

    // Desktop signed out: only the local group is shown, with no "All computers" filter.
    const app = await fixture.launchApp(localRoot, service.origin);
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
    const home = fixture.group(spaces, 0);
    const tokyo = fixture.group(spaces, 1);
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
    await expect(spaceRow(fixture.group(spaces, 1), "beta")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(agentRow("beta-agent")).toHaveAttribute("aria-current", "true");
    await expect(agentRow("alpha-agent")).not.toHaveAttribute("aria-current");
    // Remote pane header shows that computer's beta main worktree.
    await expect(pane).toContainText("beta · main", { timeout: 30_000 });

    // The remote Computer goes offline while its Spaces and last Terminal frame stay visible.
    await fixture.stopHostDaemon();
    await expect(
      fixture.group(spaces, 1).locator('[data-slot="status-dot"]').first(),
    ).toHaveAttribute("title", "Offline", { timeout: 45_000 });
    await expect(spaceRow(fixture.group(spaces, 1), "beta")).toBeVisible();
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
    const { localRoot, remote, service, github, evidence } = await fixture.twoComputers(page);
    const app = await fixture.launchApp(localRoot, service.origin);
    const window = await app.firstWindow({ timeout: 10_000 });
    const spaces = window.locator('[data-slot="sidebar-spaces"]');
    await expect(spaceRow(spaces, "alpha")).toBeVisible({ timeout: 20_000 });
    await signInDesktop(app, window, service, github);
    await window.goto(new URL("/", window.url()).href);
    const tokyo = fixture.group(spaces, 1);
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
    const { localRoot, remote, service, github, evidence } = await fixture.twoComputers(page);
    // Pre-upgrade desktop kept safeStorage-encrypted per-computer device keys in userData (`remote-devices.bin` since SIGO-112).
    const legacy = join(localRoot, "desktop", "remote-devices.bin");
    mkdirSync(dirname(legacy), { recursive: true });
    writeFileSync(legacy, "legacy device keys");
    const app = await fixture.launchApp(localRoot, service.origin);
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
    const tokyo = fixture.group(spaces, 1);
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
        fixture.hostDaemonOutput,
      );
    expect(notice, fixture.hostDaemonOutput).not.toBeNull();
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
    const { localRoot, local, remote, service, github, evidence } = await fixture.twoComputers(
      page,
      {
        approval: true,
      },
    );
    const app = await fixture.launchApp(localRoot, service.origin);
    const window = await app.firstWindow({ timeout: 10_000 });
    const spaces = window.locator('[data-slot="sidebar-spaces"]');
    await expect(spaceRow(spaces, "alpha")).toBeVisible({ timeout: 20_000 });
    await signInDesktop(app, window, service, github);
    await window.goto(new URL("/", window.url()).href);
    const localPath = await localWorkbench(window);
    await expect(spaces.locator('[data-slot="computer-spaces"]')).toHaveCount(2, {
      timeout: 30_000,
    });
    const home = fixture.group(spaces, 0);
    const tokyo = fixture.group(spaces, 1);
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
    await fixture
      .group(spaces, 1)
      .locator('[data-slot="space-row"][aria-pressed="true"]')
      .click({ button: "right" });
    await window.getByRole("menuitem", { name: "Rename Space" }).click();
    await window.getByLabel("Space name").fill("gamma");
    await window.getByLabel("Space name").press("Enter");
    await expect(spaceRow(fixture.group(spaces, 1), "gamma")).toHaveAttribute(
      "aria-pressed",
      "true",
      {
        timeout: 30_000,
      },
    );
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
    await spaceRow(fixture.group(spaces, 0), "alpha").click();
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
    await expect(spaceRow(fixture.group(spaces, 1), "beta")).toHaveAttribute(
      "aria-pressed",
      "true",
      {
        timeout: 30_000,
      },
    );
    await window.screenshot({ path: join(evidence, "remote-new-terminal.png") });
  });
});
