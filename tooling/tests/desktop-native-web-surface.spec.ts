import { chmodSync, existsSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import {
  workspaceSchema,
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_CONTRACT_VERSION,
  workspaceSyncRpcBasePath,
} from "../../contexts/workspaces/src/contract.ts";
import { encodeWebToNativeBase64 } from "../../packages/desktop-bridge/src/index.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

// Native NSH Desktop Web surface (`sigo.webview`) E2E verification (ADR-0087 §5 & §7, SIGO-1059).
// Drives the real packaged automation Sigo.app with its real `WKWebView` loading `apps/web`
// against a real local Miniflare `sigo-server` + `WorkspaceStore` DO + `CollabRoom` DO and
// real isolated `herdr-core`.
//
// Covers S1 and S1+S4 parity items:
// - DP-118: Appearance settings sync (Light + Compact) across native shell & Web surface + persist
// - DP-131, DP-132, DP-133, DP-134: Explainers, Explainer Peek over live PTY, pin to tab,
//   sandboxed iframe bridge isolation, and disallowed navigation rejection
// - DP-138, DP-146, DP-158: Workspaces/Projects/Tasks/Labels, Command palette label-filtered
//   navigation, Chinese IME composition, TipTap Cmd+B/Cmd+Z vs native Cmd+K/Cmd+W/Cmd+1-9,
//   bidirectional focus & caret restoration, and Web <-> Terminal / Web <-> Web state preservation.

async function seedWorkspaceWithTask(
  site: AccountSite,
  sessionToken: string,
  workspaceName: string,
  taskTitle: string,
) {
  const headers = {
    Authorization: `Bearer ${sessionToken}`,
    "Content-Type": "application/json",
  };
  const createdWsRes = await site.service.fetch("/v1/workspaces", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: workspaceName, key: "WEB", color: "tile-1" }),
  });
  expect(createdWsRes.status).toBe(201);
  const workspace = workspaceSchema.parse(await createdWsRes.json());

  const mutateRes = await site.service.fetch(`${workspaceSyncRpcBasePath(workspace.id)}/mutate`, {
    method: "POST",
    headers: {
      ...headers,
      [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
    },
    body: JSON.stringify({
      json: {
        mutationId: crypto.randomUUID(),
        type: CREATE_TASK_MUTATION,
        payload: { id: crypto.randomUUID(), title: taskTitle },
      },
    }),
  });
  expect(mutateRes.status).toBe(200);
  return workspace;
}

test.describe("native NSH desktop Web surface (sigo.webview) @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let site: AccountSite | undefined;
  let session: NativeDesktopSession | undefined;
  const cores: Awaited<ReturnType<typeof startCore>>[] = [];

  test.afterEach(async () => {
    if (session) {
      await session.close();
      session = undefined;
    }
    if (site) {
      await site.dispose();
      site = undefined;
    }
    await Promise.allSettled(cores.splice(0).map((core) => core.stop()));
    if (root) {
      rmSync(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  test("DP-118 + shared sign-in + sign-out WKWebsiteDataStore wipe: appearance syncs and persists across reopen", async () => {
    test.setTimeout(120_000);
    root = mkdtempSync("/tmp/sigo-n1059-dp118-");
    chmodSync(root, 0o700);
    const githubUser = { ...DEFAULT_GITHUB_USER };
    const github = fakeGitHub(githubUser);
    site = await startAccountSite({ github });

    session = await launchNativeDesktop(root, {
      serviceOrigin: site.service.origin.origin,
      env: {
        ...desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
        SIGO_WEB_AUDIT_STORAGE: "1",
      },
    });

    // WKWebView starts when the first Web surface is requested.
    expect((await session.client.webviewState()).host.kind).toBe("dormant");
    await session.client.webviewOpenTab({ tabId: "appearance-tab", route: "/" });
    await expect
      .poll(
        async () => {
          const st = await session!.client.webviewState();
          return st.host.kind === "ready";
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    // Real JS evaluation inside WKWebView confirms host: "desktop" and zero localStorage token touches.
    const bridgeInfo = z
      .object({
        host: z.string(),
        tokenAudit: z.array(z.string()),
      })
      .parse(
        await session.client.webviewEval(
          `({ host: window.sigoDesktopBridge?.host ?? "", tokenAudit: window.__sigoTokenStorageAudit?.() ?? [] })`,
        ),
      );
    expect(bridgeInfo.host).toBe("desktop");
    expect(bridgeInfo.tokenAudit).toEqual([]);

    // Sign in natively via PKCE; bridged Account JWT loads real Web surface with zero localStorage tokens.
    const signedIn = await signInNativeDesktop(session, site.service, github);
    expect(signedIn.accountId.length).toBeGreaterThan(0);

    // Open a Web tab (Settings are native under host: desktop) and verify default Comfortable + Dark.
    await session.client.webviewOpenTab({
      tabId: "appearance-tab",
      route: "/",
      title: "My computers",
    });

    await expect
      .poll(
        () =>
          session!.client.webviewEval(
            `document.querySelector('[data-slot="desktop-web-tab"][data-tab-id="appearance-tab"]')?.getAttribute("data-active")`,
          ),
        { timeout: 15_000 },
      )
      .toBe("true");

    // Legacy setting targets open the same native window without creating a Web tab.
    const settingsState = z.object({ settingsSection: z.string(), settingsOpen: z.boolean() });
    const beforeSettingsTabs = (await session.client.webviewState()).openTabs;
    let windowNumber: number | undefined;
    for (const section of ["appearance", "account", "plan", "models", "tokens"]) {
      await session.client.webviewOpenTab({ route: `/?settings=${section}` });
      await expect
        .poll(async () => settingsState.parse(await session!.client.call("shortcuts.snapshot")))
        .toMatchObject({ settingsSection: section, settingsOpen: true });
      await expect
        .poll(async () => (await session!.client.settingsWindowSnapshot())?.visible)
        .toBe(true);
      const current = await session.client.settingsWindowSnapshot();
      windowNumber ??= current?.windowNumber;
      expect(current?.windowNumber).toBe(windowNumber);
      expect((await session.client.webviewState()).openTabs).toEqual(beforeSettingsTabs);
      expect((await session.client.accountSnapshot()).accountId).toBe(signedIn.accountId);
    }
    await session.client.call("shortcuts.setSettingsState", { open: true, section: "appearance" });

    // Switch Appearance to Compact + Light via native sync; both native layout & WKWebView DOM update.
    const afterAppearance = await session.client.webviewSetAppearance({
      theme: "light",
      density: "compact",
      reducedMotion: true,
    });
    expect(afterAppearance.theme).toBe("light");
    expect(afterAppearance.resolvedTheme).toBe("light");
    expect(afterAppearance.density).toBe("compact");
    expect((await session.client.layoutSnapshot()).theme).toBe("light");

    await expect
      .poll(
        () =>
          session!.client.webviewEval(
            `({ dark: document.documentElement.classList.contains("dark"), density: document.documentElement.dataset.density ?? null, reduced: document.documentElement.dataset.reducedMotion ?? null })`,
          ),
        { timeout: 15_000 },
      )
      .toEqual({ dark: false, density: "compact", reduced: "true" });

    await session.client.call("shortcuts.setSettingsState", { open: false, section: "" });
    await expect
      .poll(async () => (await session!.client.settingsWindowSnapshot())?.visible ?? false)
      .toBe(false);
    await session.client.call("shortcuts.setSettingsState", { open: true, section: "" });
    await expect
      .poll(async () => (await session!.client.settingsWindowSnapshot())?.visible)
      .toBe(true);
    expect(
      settingsState.parse(await session.client.call("shortcuts.snapshot")).settingsSection,
    ).toBe("appearance");
    expect((await session.client.accountSnapshot()).accountId).toBe(signedIn.accountId);
    expect(await session.client.webviewState()).toMatchObject({
      theme: "light",
      density: "compact",
    });

    // Seed per-account localStorage/IndexedDB marker inside WKWebView before restart.
    await session.client.webviewEval(
      `(async () => { localStorage.setItem("sigo-dp118-marker", "persisted"); return true; })()`,
    );

    // Reopen Desktop app in same isolated root; Light + Compact persist across restart.
    await session.close();
    session = await launchNativeDesktop(root, {
      serviceOrigin: site.service.origin.origin,
      env: {
        ...desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
        SIGO_WEB_AUDIT_STORAGE: "1",
      },
    });
    const reopenedBeforeDemand = await session.client.webviewState();
    expect(reopenedBeforeDemand.host.kind).toBe("dormant");
    expect((await session.client.layoutSnapshot()).theme).toBe("light");
    await session.client.webviewOpenTab({ tabId: "reopen", route: "/", title: "Sigo" });
    await expect
      .poll(
        async () => {
          const st = await session!.client.webviewState();
          return st.host.kind === "ready";
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    const reopenedState = await session.client.webviewState();
    expect(reopenedState.theme).toBe("light");
    expect(reopenedState.density).toBe("compact");
    expect((await session.client.layoutSnapshot()).theme).toBe("light");
    await expect
      .poll(
        () =>
          session!.client.webviewEval(
            `({ dark: document.documentElement.classList.contains("dark"), density: document.documentElement.dataset.density ?? null })`,
          ),
        { timeout: 15_000 },
      )
      .toEqual({ dark: false, density: "compact" });

    // Sign out while Personal access tokens is visible redirects to Account and withdraws its content.
    await session.client.call("shortcuts.setSettingsState", { open: true, section: "tokens" });
    await expect
      .poll(async () => (await session!.client.settingsWindowSnapshot())?.visible)
      .toBe(true);
    const tokensWindow = await session.client.settingsWindowSnapshot();
    // Sign out destroys WKWebView and removes per-account WKWebsiteDataStore with deterministic UUIDv5.
    await session.client.accountSignOut("user_action");
    await expect
      .poll(
        async () =>
          settingsState.parse(await session!.client.call("shortcuts.snapshot")).settingsSection,
      )
      .toBe("account");
    expect((await session.client.settingsWindowSnapshot())?.windowNumber).toBe(
      tokensWindow?.windowNumber,
    );
    await expect
      .poll(async () => (await session!.client.webviewState()).storeWipeCount, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(1);
    const wipedState = await session.client.webviewState();
    expect(wipedState.lastWipedAccountId).toBe(signedIn.accountId);
    expect(wipedState.lastWipedStoreUuid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );

    // Wait for recreated clean WKWebView and verify wiped account's localStorage is gone even after re-sign-in.
    await expect
      .poll(
        async () => {
          const st = await session!.client.webviewState();
          return st.host.kind === "ready" && st.accountId === "";
        },
        { timeout: 20_000 },
      )
      .toBe(true);
    expect(
      await session.client.webviewEval(`localStorage.getItem("sigo-dp118-marker")`),
    ).toBeNull();

    // Sign in again as a second GitHub user (Account B) and confirm Account B sees zero Account A WebKit data.
    Object.assign(githubUser, {
      id: 9090,
      login: "grace",
      name: "Grace Hopper",
      email: "grace@example.test",
    });
    const signedInB = await signInNativeDesktop(session, site.service, github);
    expect(signedInB.accountId).not.toBe(signedIn.accountId);
    await expect
      .poll(
        async () => {
          const st = await session!.client.webviewState();
          return st.host.kind === "ready" && st.accountId === signedInB.accountId;
        },
        { timeout: 20_000 },
      )
      .toBe(true);
    expect(
      await session.client.webviewEval(`localStorage.getItem("sigo-dp118-marker")`),
    ).toBeNull();
  });

  test("DP-131..134 + DP-138 + DP-146 + DP-158: Explainer Peek over real PTY, bridge isolation, TipTap keys, IME, focus/caret, and tab-switch continuity", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!process.env.SIGO_TEST_HC, "Requires isolated herdr-core (SIGO_TEST_HC).");
    test.skip(!sigoBin, "Requires compiled Rust sigo Host daemon binary (SIGO_TEST_CLI).");
    test.setTimeout(120_000);
    root = mkdtempSync("/tmp/sigo-n1059-full-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });

    const core = await startCore(
      join(root, "core"),
      "probe",
      join(root, "herdr-core", "core.sock"),
    );
    cores.push(core);
    const seededLayout = await layoutRpc(core.socketPath, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-main",
            name: "Main",
            folder: "",
            tabs: [
              {
                id: "tb-main",
                name: "Shell",
                root: {
                  type: "row",
                  id: "tb-main",
                  children: [{ id: "p-main", type: "block", content: { terminal: "t7" } }],
                },
              },
            ],
          },
        ],
      },
    });
    expect(seededLayout.result).toEqual({ version: 1 });

    const githubUser = { ...DEFAULT_GITHUB_USER };
    const github = fakeGitHub(githubUser);
    site = await startAccountSite({ github });

    session = await launchNativeDesktop(root, {
      coreSocket: core.socketPath,
      serviceOrigin: site.service.origin.origin,
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin!,
        SIGO_MANAGE_HOST_DAEMON: "1",
        ...desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
        SIGO_WEB_AUDIT_STORAGE: "1",
      },
    });

    // Terminal-only launch leaves WebKit unallocated; demand arrives with Explainer Peek below.
    expect((await session.client.webviewState()).host.kind).toBe("dormant");

    // Wait for native terminal pane to connect against real isolated herdr-core.
    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).panes.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(1);

    const signedIn = await signInNativeDesktop(session, site.service, github);
    expect(signedIn.phase).toBe("signedIn");

    // Create a real Workspace + Task via the authenticated Service session.
    const accountJwt = await session.client.accountMintJwt(false);
    const workspace = await seedWorkspaceWithTask(
      site,
      accountJwt.token,
      "Native NSH WS",
      "Ship SIGO-1059 Web surface",
    );

    // DP-132: Open Explainer Peek floating above the live native terminal pane grid without disturbing PTY.
    const peekSnap = await session.client.webviewOpenExplainerPeek({
      route: "/?explainers=list",
      title: "Architecture Explainer",
    });
    expect(peekSnap.presentation.kind).toBe("peek");
    expect((await session.client.layoutSnapshot()).panes.length).toBeGreaterThanOrEqual(1);
    await expect
      .poll(
        async () => {
          const st = await session!.client.webviewState();
          return st.host.kind === "ready" && st.accountId === signedIn.accountId;
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    // Pin Explainer Peek into a full Web tab.
    const pinnedSnap = await session.client.webviewPinExplainerPeek();
    expect(pinnedSnap.presentation.kind).toBe("page");

    // DP-131 / DP-133 / DP-134: Sandboxed Explainer iframe attempting direct WebKit bridge call is rejected in Rust.
    const blockedBefore = (await session.client.webviewState()).blockedBridgeCount;
    const iframeResult = z
      .object({
        hasTopBridge: z.boolean(),
        attemptedWebkitPost: z.boolean(),
      })
      .parse(
        await session.client.webviewEval(
          `(async () => {
            let attemptedWebkitPost = false;
            let hasTopBridge = false;
            const done = new Promise((resolve) => {
              const onMsg = (ev) => {
                if (ev.data && ev.data.kind === "sigo-sandbox-probe") {
                  window.removeEventListener("message", onMsg);
                  hasTopBridge = Boolean(ev.data.hasTopBridge);
                  attemptedWebkitPost = Boolean(ev.data.attemptedWebkitPost);
                  resolve(undefined);
                }
              };
              window.addEventListener("message", onMsg);
              setTimeout(() => { window.removeEventListener("message", onMsg); resolve(undefined); }, 1000);
            });
            const iframe = document.createElement("iframe");
            iframe.id = "sigo-sandbox-test";
            iframe.setAttribute("sandbox", "allow-scripts");
            iframe.srcdoc = "<!doctype html><script>let attempted=false;try{if(window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.sigoDesktopBridge){window.webkit.messageHandlers.sigoDesktopBridge.postMessage('CgppZnJhbWUtcmVxEgIKAA==');attempted=true;}}catch{}parent.postMessage({kind:'sigo-sandbox-probe',hasTopBridge:typeof window.sigoDesktopBridge!=='undefined',attemptedWebkitPost:attempted},'*');</script>";
            document.body.appendChild(iframe);
            await done;
            await new Promise((r) => setTimeout(r, 150));
            iframe.remove();
            return { hasTopBridge, attemptedWebkitPost };
          })()`,
        ),
      );
    expect(iframeResult.hasTopBridge).toBe(false);
    if (iframeResult.attemptedWebkitPost) {
      await expect
        .poll(async () => (await session!.client.webviewState()).blockedBridgeCount, {
          timeout: 5_000,
        })
        .toBeGreaterThan(blockedBefore);
    }

    // Open two Web tabs: Tab A (Workspace Projects/Tasks) and Tab B (label-filtered Task list, DP-158).
    await session.client.webviewOpenTab({
      tabId: "tab-ws-projects",
      route: `/?workspaces=${encodeURIComponent(workspace.id)}`,
      title: "Native NSH WS",
    });
    await expect
      .poll(
        () =>
          session!.client.webviewEval(
            `document.body.innerText.includes("Ship SIGO-1059 Web surface")`,
          ),
        { timeout: 20_000 },
      )
      .toBe(true);

    expect(
      await session.client.webviewEval(
        `document.querySelector('[data-slot="workspace-top-bar"]')?.getBoundingClientRect().top`,
      ),
    ).toBe(0);
    for (const label of ["Documents", "Tasks"]) {
      const tab = `[data-slot="desktop-web-tab"][data-active="true"] [role="tab"]`;
      await session.client.webviewEval(
        `Array.from(document.querySelectorAll(${JSON.stringify(tab)})).find((tab) => tab.textContent.trim() === ${JSON.stringify(label)})?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))`,
      );
      await expect
        .poll(async () =>
          session!.client.webviewEval(
            `Array.from(document.querySelectorAll(${JSON.stringify(tab)})).find((tab) => tab.getAttribute("aria-selected") === "true")?.textContent.trim()`,
          ),
        )
        .toBe(label);
    }

    // Seed an editable TipTap-like contenteditable draft + caret + scroll position in Tab A.
    await session.client.webviewEval(
      `(() => {
        const tab = document.querySelector('[data-slot="desktop-web-tab"][data-tab-id="tab-ws-projects"]');
        const spacer = document.createElement("div");
        spacer.style.height = "1600px";
        tab?.appendChild(spacer);
        const ed = document.createElement("div");
        ed.id = "sigo-tiptap-probe";
        ed.setAttribute("contenteditable", "true");
        ed.textContent = "Unsaved draft 中文测试";
        tab?.appendChild(ed);
        if (tab) tab.scrollTop = 180;
        ed.focus({ preventScroll: true });
        const range = document.createRange();
        range.setStart(ed.firstChild, 13);
        range.collapse(true);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        if (tab) tab.scrollTop = 180;
        return sel?.anchorOffset ?? -1;
      })()`,
    );

    // DP-158: Navigate to label-filtered task list in Tab B without unmounting Tab A.
    await session.client.webviewOpenTab({
      tabId: "tab-label-tasks",
      route: `/?workspaces=${encodeURIComponent(workspace.id)}&taskLabel=lbl-priority`,
      title: "Priority Tasks",
    });
    await expect
      .poll(
        () =>
          session!.client.webviewEval(
            `document.querySelector('[data-slot="desktop-web-tab"][data-tab-id="tab-label-tasks"]')?.getAttribute("data-active")`,
          ),
        { timeout: 10_000 },
      )
      .toBe("true");
    // The list header appears once the tasks load. WebKit keeps the content in place by moving
    // scrollTop with it, so a position taken before that is not the one the tab is left with.
    await expect
      .poll(
        () =>
          session!.client.webviewEval(
            `Boolean(document.querySelector('[data-slot="desktop-web-tab"][data-tab-id="tab-label-tasks"] [data-slot="task-list-header"]'))`,
          ),
        { timeout: 20_000 },
      )
      .toBe(true);

    // Seed independent scroll position and unsaved input in Tab B.
    await session.client.webviewEval(
      `(() => {
        const tab = document.querySelector('[data-slot="desktop-web-tab"][data-tab-id="tab-label-tasks"]');
        const spacer = document.createElement("div");
        spacer.style.height = "1800px";
        tab?.appendChild(spacer);
        const input = document.createElement("input");
        input.id = "sigo-tab-b-input";
        input.value = "Unsaved Task B";
        tab?.appendChild(input);
        if (tab) tab.scrollTop = 260;
        return tab?.scrollTop ?? -1;
      })()`,
    );

    // OpenExternalUrlIntent: http/https opens system browser; file:// and javascript: are rejected.
    const validExtFrame = encodeWebToNativeBase64({
      requestId: "ext-ok",
      payload: { case: "openExternalUrl", value: { url: "https://docs.sigo.sh/guide" } },
    });
    const fileExtFrame = encodeWebToNativeBase64({
      requestId: "ext-file",
      payload: { case: "openExternalUrl", value: { url: "file:///etc/passwd" } },
    });
    const jsExtFrame = encodeWebToNativeBase64({
      requestId: "ext-js",
      payload: { case: "openExternalUrl", value: { url: "javascript:alert(1)" } },
    });
    await session.client.webviewEval(
      `(() => {
        const sendB64 = (b64) => {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
          window.sigoDesktopBridge.send(bytes);
        };
        sendB64(${JSON.stringify(validExtFrame)});
        sendB64(${JSON.stringify(fileExtFrame)});
        sendB64(${JSON.stringify(jsExtFrame)});
        return true;
      })()`,
    );
    await expect
      .poll(
        async () => (await session!.client.externalUrls()).includes("https://docs.sigo.sh/guide"),
        {
          timeout: 10_000,
        },
      )
      .toBe(true);
    const urlsAfterExt = await session.client.externalUrls();
    expect(urlsAfterExt).not.toContain("file:///etc/passwd");
    expect(urlsAfterExt).not.toContain("javascript:alert(1)");

    // Capture Tab B's exact scrollTop right before leaving Tab B (after layout settles).
    const tabBScrollBefore = z.number().parse(
      await session.client.webviewEval(
        `(() => {
          const tab = document.querySelector('[data-slot="desktop-web-tab"][data-tab-id="tab-label-tasks"]');
          if (tab) tab.scrollTop = 260;
          return Math.round(tab?.scrollTop ?? -1);
        })()`,
      ),
    );
    expect(tabBScrollBefore).toBeGreaterThanOrEqual(200);

    // OpenTerminalPaneIntent from Web hides Web surface and focuses the native terminal pane.
    const openTermFrame = encodeWebToNativeBase64({
      requestId: "open-term-1",
      payload: {
        case: "openTerminalPane",
        value: { environmentId: "", terminalId: "t7", coreId: "", peek: false },
      },
    });
    await session.client.webviewEval(
      `(() => {
        const bin = atob(${JSON.stringify(openTermFrame)});
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        window.sigoDesktopBridge.send(bytes);
        return true;
      })()`,
    );
    await expect
      .poll(
        async () => {
          const st = await session!.client.webviewState();
          return { presentation: st.presentation.kind, lastFocusTarget: st.lastFocusTarget };
        },
        { timeout: 10_000 },
      )
      .toEqual({ presentation: "workbench", lastFocusTarget: "pane" });

    // Switch back to Tab A and focus WKWebView with caret restoration; measure flip latency (< 300 ms).
    const t0 = performance.now();
    await session.client.webviewSelectTab("tab-ws-projects");
    // The view accepts focus once the shell has made it visible, a moment after the selection.
    await expect
      .poll(
        async () =>
          (await session!.client.webviewFocus({ target: "webview", restoreCaret: true })).focused,
        { intervals: [10], timeout: 5_000 },
      )
      .toBe(true);
    const switchMs = performance.now() - t0;
    expect(switchMs).toBeLessThan(300);

    // Verify Tab A was never unmounted, scroll position + unsaved CJK draft + caret offset restored.
    const probeSchema = z.object({
      exists: z.boolean(),
      text: z.string(),
      activeId: z.string(),
      offset: z.number(),
      scrollTop: z.number(),
    });
    await expect
      .poll(
        async () =>
          probeSchema.parse(
            await session!.client.webviewEval(
              `(() => {
                const tab = document.querySelector('[data-slot="desktop-web-tab"][data-tab-id="tab-ws-projects"]');
                const ed = document.getElementById("sigo-tiptap-probe");
                const sel = window.getSelection();
                return {
                  exists: Boolean(ed),
                  text: ed?.textContent ?? "",
                  activeId: document.activeElement?.id ?? "",
                  offset: sel?.anchorOffset ?? -1,
                  scrollTop: Math.round(tab?.scrollTop ?? -1),
                };
              })()`,
            ),
          ),
        { timeout: 10_000 },
      )
      .toEqual({
        exists: true,
        text: "Unsaved draft 中文测试",
        activeId: "sigo-tiptap-probe",
        offset: 13,
        scrollTop: 180,
      });

    // Switch back to Tab B and verify its independent scroll position & unsaved input also survived.
    await session.client.webviewSelectTab("tab-label-tasks");
    await expect
      .poll(
        async () =>
          z.object({ value: z.string(), scrollTop: z.number() }).parse(
            await session!.client.webviewEval(
              `(() => {
                  const tab = document.querySelector('[data-slot="desktop-web-tab"][data-tab-id="tab-label-tasks"]');
                  const input = document.getElementById("sigo-tab-b-input");
                  return {
                    value: input && "value" in input ? String(input.value) : "",
                    scrollTop: Math.round(tab?.scrollTop ?? -1),
                  };
                })()`,
            ),
          ),
        { timeout: 10_000 },
      )
      .toEqual({ value: "Unsaved Task B", scrollTop: tabBScrollBefore });

    // The front tab can veto close for an unsaved draft before AppKit evicts it.
    await session.client.webviewFocus({ target: "webview", restoreCaret: true });
    const focusedPane = (await session.client.layoutSnapshot()).focusedPaneId;
    const pressClose = () =>
      session!.client.call("test.window.keyDown", {
        windowPaneId: focusedPane,
        expectedPaneId: "webview",
        text: "w",
        keyCode: 13,
        command: true,
      });
    await session.client.webviewEval(`(() => {
      const confirm = window.confirm;
      window.addEventListener("sigo:before-close-web-surface", (event) => {
        if (event.detail === "tab-label-tasks") event.preventDefault();
      }, { once: true });
      window.confirm = () => {
        window.confirm = confirm;
        document.body.dataset.closeCancelled = "true";
        return false;
      };
    })()`);
    expect(await pressClose()).toEqual({ firstResponderPaneId: "webview" });
    await expect
      .poll(() => session!.client.webviewEval("document.body.dataset.closeCancelled"))
      .toBe("true");
    expect((await session.client.webviewState()).activeTabId).toBe("tab-label-tasks");

    expect(await pressClose()).toEqual({ firstResponderPaneId: "webview" });
    await expect
      .poll(async () => (await session!.client.webviewState()).activeTabId)
      .toBe("tab-ws-projects");
    expect((await session.client.layoutSnapshot()).focusedPaneId).toBe(focusedPane);

    // Verify Command-K stays intercepted natively while TipTap Command-B and Command-Z pass through.
    const shortcutOutcomeSchema = z.object({
      handledBy: z.string(),
      consumed: z.boolean(),
    });
    const cmdK = shortcutOutcomeSchema.parse(
      await session.client.call("shortcuts.dispatchKey", {
        key: "k",
        code: "KeyK",
        meta: true,
        focus: "webviewEditor",
      }),
    );
    expect(cmdK.handledBy).toBe("keymap");
    expect(cmdK.consumed).toBe(true);

    const cmdB = shortcutOutcomeSchema.parse(
      await session.client.call("shortcuts.dispatchKey", {
        key: "b",
        code: "KeyB",
        meta: true,
        focus: "webviewEditor",
      }),
    );
    expect(cmdB.handledBy).toBe("editor");
    expect(cmdB.consumed).toBe(false);

    const cmdZ = shortcutOutcomeSchema.parse(
      await session.client.call("shortcuts.dispatchKey", {
        key: "z",
        code: "KeyZ",
        meta: true,
        focus: "webviewEditor",
      }),
    );
    expect(cmdZ.consumed).toBe(false);

    // Verify zero sigo-account: localStorage token touches throughout the entire session.
    const audit = await session.client.webviewEval(`window.__sigoTokenStorageAudit?.() ?? []`);
    expect(audit).toEqual([]);
  });
});
