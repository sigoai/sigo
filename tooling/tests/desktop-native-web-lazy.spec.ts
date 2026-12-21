import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { followDesktopSignIn } from "../../apps/server/test/desktop.ts";
import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { discoverWebKitHelperPids } from "../bench/desktop-nsh/lib/memory-sampler.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Native NSH Desktop demand-allocated WebKit lifecycle (ADR-0093 Web surfaces, SIGO-1150):
// - terminal-only launch leaves WebKit unallocated;
// - first open shows immediate loading state and allocates one shared WKWebView;
// - hidden surface pauses presentation/bridge work and tab switches retain drafts/selection/scroll;
// - closing the last window releases WebKit, and reopening a restored Web surface demands a new instance.

const hc = process.env.SIGO_TEST_HC;

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

function webKitHelperPidSet(): Set<number> {
  return new Set(discoverWebKitHelperPids("Sigo").map((helper) => helper.pid));
}

function newHelperPids(baseline: ReadonlySet<number>): number[] {
  return [...webKitHelperPidSet()].filter((pid) => !baseline.has(pid));
}

test.describe("native NSH desktop lazy WebKit lifecycle @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let site: AccountSite | undefined;
  let session: NativeDesktopSession | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;

  test.afterEach(async () => {
    if (session) {
      await session.close();
      session = undefined;
    }
    if (site) {
      await site.dispose();
      site = undefined;
    }
    if (core) {
      await core.stop();
      core = undefined;
    }
    if (root) {
      rmSync(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  test("terminal-only launch allocates no WebKit; first open shares one instance; hidden pauses and retains tabs; closed window releases it", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc || !sigoBin, "Requires SIGO_TEST_HC and compiled Rust sigo binary.");
    test.setTimeout(150_000);

    root = mkdtempSync("/tmp/sigo-1150-lazy-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "web-lazy", coreSocket);
    await seedSinglePaneSpace(coreSocket);

    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });
    const baselineHelpers = webKitHelperPidSet();
    session = await launchNativeDesktop(root, {
      coreSocket,
      serviceOrigin: site.service.origin.origin,
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin,
        SIGO_MANAGE_HOST_DAEMON: "1",
        SIGO_WEB_DEV_ORIGIN: site.webOrigin,
      },
    });

    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 20_000 })
      .toBe("connected");
    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).panes.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(1);
    await new Promise((resolve) => setTimeout(resolve, 600));

    const cold = await session.client.webviewState();
    expect(cold).toMatchObject({
      mounted: false,
      ready: false,
      visible: false,
      openTabs: [],
    });
    expect(newHelperPids(baselineHelpers)).toEqual([]);

    // Pre-WebKit shell theme/typed projection comes from native state without allocating WebKit.
    const appearance = await session.client.webviewSetAppearance({
      theme: "dark",
      density: "comfortable",
    });
    expect(appearance.theme).toBe("dark");
    expect((await session.client.layoutSnapshot()).theme).toBe("dark");
    expect(newHelperPids(baselineHelpers)).toEqual([]);

    // Native sign-in does not allocate WebKit; the first Web open binds the signed-in store.
    await session.client.accountSignIn();
    const authUrl = (await session.client.externalUrls()).at(-1);
    expect(authUrl).toBeDefined();
    const { deepLink } = await followDesktopSignIn(site.service, github, authUrl!);
    await session.client.injectDeepLink(deepLink);
    await expect
      .poll(async () => (await session!.client.accountSnapshot()).phase, { timeout: 15_000 })
      .toBe("signedIn");
    expect((await session.client.webviewState()).mounted).toBe(false);
    expect(newHelperPids(baselineHelpers)).toEqual([]);

    // First explicit open: visible state flips synchronously for immediate loading feedback, then
    // one shared WKWebView instance allocates and becomes ready.
    const openedA = await session.client.webviewOpenTab({
      tabId: "tab-a",
      route: "/",
      title: "Home",
    });
    // The synchronous ack returns visible=true while WebKit is still cold (ready=false), which
    // renders the native loading skeleton immediately before any WebKit load completes.
    expect(openedA).toMatchObject({
      visible: true,
      ready: false,
      peekOpen: false,
      activeTabId: "tab-a",
    });
    expect(openedA.openTabs.map((tab) => tab.tabId)).toEqual(["tab-a"]);
    await expect
      .poll(
        async () => {
          const state = await session!.client.webviewState();
          return state.mounted && state.ready;
        },
        { timeout: 25_000 },
      )
      .toBe(true);
    const helpersAfterOpen = newHelperPids(baselineHelpers);
    expect(helpersAfterOpen.length).toBeGreaterThan(0);
    const webContentPidsAfterOpen = discoverWebKitHelperPids("Sigo")
      .filter((helper) => helper.name.endsWith("Web Content"))
      .map((helper) => helper.pid)
      .filter((pid) => !baselineHelpers.has(pid));
    expect(webContentPidsAfterOpen.length).toBeGreaterThanOrEqual(1);

    const evalReady = await session.client.webviewEval("document.readyState");
    expect(typeof evalReady).toBe("string");

    // Seed draft, selection, and scroll in Tab A while it is active.
    const scrollA = z.number().parse(
      await session.client.webviewEval(
        `(() => {
          const tabA = document.querySelector('[data-slot="desktop-web-tab"][data-tab-id="tab-a"]');
          const spacerA = document.createElement("div");
          spacerA.style.height = "1600px";
          tabA.appendChild(spacerA);
          const editor = document.createElement("div");
          editor.id = "draft-a";
          editor.setAttribute("contenteditable", "true");
          editor.textContent = "Unsaved Draft A";
          tabA.appendChild(editor);
          editor.focus({ preventScroll: true });
          const range = document.createRange();
          range.setStart(editor.firstChild, 7);
          range.collapse(true);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          tabA.scrollTop = 140;
          return Math.round(tabA.scrollTop);
        })()`,
      ),
    );
    expect(scrollA).toBe(140);

    // Opened tabs share the same WebKit instance.
    await session.client.webviewOpenTab({
      tabId: "tab-b",
      route: "/?tab=documents",
      title: "Documents",
    });
    await expect
      .poll(
        () =>
          session!.client.webviewEval(
            `document.querySelector('[data-slot="desktop-web-tab"][data-tab-id="tab-b"]')?.getAttribute("data-active")`,
          ),
        { timeout: 15_000 },
      )
      .toBe("true");
    const webContentPidsAfterSecondTab = discoverWebKitHelperPids("Sigo")
      .filter((helper) => helper.name.endsWith("Web Content"))
      .map((helper) => helper.pid)
      .filter((pid) => !baselineHelpers.has(pid));
    expect(webContentPidsAfterSecondTab).toEqual(webContentPidsAfterOpen);

    // Seed independent draft and scroll in Tab B.
    const scrollB = z.number().parse(
      await session.client.webviewEval(
        `(() => {
          const tabB = document.querySelector('[data-slot="desktop-web-tab"][data-tab-id="tab-b"]');
          const spacerB = document.createElement("div");
          spacerB.style.height = "1700px";
          tabB.appendChild(spacerB);
          const input = document.createElement("input");
          input.id = "draft-b";
          input.value = "Unsaved Task B";
          tabB.appendChild(input);
          tabB.scrollTop = 240;
          return Math.round(tabB.scrollTop);
        })()`,
      ),
    );
    expect(scrollB).toBe(240);

    // Hide the surface: presentation pauses and queued preference work waits until shown.
    await session.client.webviewHide();
    await expect
      .poll(() => session!.client.webviewEval("window.__sigoSurfaceVisible === false"))
      .toBe(true);
    expect(
      await session.client.webviewEval(
        `document.documentElement.dataset.sigoSurfaceVisible === "false"`,
      ),
    ).toBe(true);

    const hiddenAppearance = await session.client.webviewSetAppearance({
      theme: "light",
      density: "compact",
    });
    expect(hiddenAppearance).toMatchObject({
      theme: "light",
      resolvedTheme: "light",
      density: "compact",
    });
    expect((await session.client.layoutSnapshot()).theme).toBe("light");
    await new Promise((resolve) => setTimeout(resolve, 400));
    const hiddenDom = z
      .object({ dark: z.boolean(), density: z.string().nullable() })
      .parse(
        await session.client.webviewEval(
          `({ dark: document.documentElement.classList.contains("dark"), density: document.documentElement.dataset.density ?? null })`,
        ),
      );
    expect(hiddenDom).toEqual({ dark: true, density: null });

    // Showing again flushes paused work and tab switches retain drafts, selection, and scroll.
    await session.client.webviewSelectTab("tab-a");
    await expect
      .poll(() => session!.client.webviewEval("window.__sigoSurfaceVisible === true"))
      .toBe(true);
    await expect
      .poll(() =>
        session!.client.webviewEval(
          `({ dark: document.documentElement.classList.contains("dark"), density: document.documentElement.dataset.density ?? null })`,
        ),
      )
      .toEqual({ dark: false, density: "compact" });

    await session.client.webviewFocus({ target: "webview", restoreCaret: true });
    const tabAState = z
      .object({
        exists: z.boolean(),
        text: z.string(),
        offset: z.number(),
        scrollTop: z.number(),
      })
      .parse(
        await session.client.webviewEval(
          `(() => {
            const tab = document.querySelector('[data-slot="desktop-web-tab"][data-tab-id="tab-a"]');
            const editor = document.getElementById("draft-a");
            const selection = window.getSelection();
            return {
              exists: Boolean(editor),
              text: editor?.textContent ?? "",
              offset: selection?.anchorOffset ?? -1,
              scrollTop: Math.round(tab?.scrollTop ?? -1),
            };
          })()`,
        ),
      );
    expect(tabAState).toMatchObject({
      exists: true,
      text: "Unsaved Draft A",
      offset: 7,
      scrollTop: 140,
    });

    await session.client.webviewSelectTab("tab-b");
    const tabBState = z.object({ value: z.string(), scrollTop: z.number() }).parse(
      await session.client.webviewEval(
        `(() => {
          const tab = document.querySelector('[data-slot="desktop-web-tab"][data-tab-id="tab-b"]');
          const input = document.getElementById("draft-b");
          return { value: input?.value ?? "", scrollTop: Math.round(tab?.scrollTop ?? -1) };
        })()`,
      ),
    );
    expect(tabBState).toEqual({ value: "Unsaved Task B", scrollTop: 240 });

    // Closing the last window releases the window's WebKit instance; reopening the restored visible
    // surface demands a new instance only after the window is open again.
    await session.client.webviewSelectTab("tab-a");
    await session.client.windowClose();
    await expect
      .poll(async () => (await session!.client.windowLifecycle()).open, { timeout: 10_000 })
      .toBe(false);
    await expect
      .poll(async () => (await session!.client.webviewState()).mounted, { timeout: 10_000 })
      .toBe(false);
    await expect
      .poll(
        () =>
          discoverWebKitHelperPids("Sigo")
            .filter((helper) => helper.name.endsWith("Web Content"))
            .map((helper) => helper.pid)
            .filter((pid) => !baselineHelpers.has(pid)).length,
        { timeout: 10_000 },
      )
      .toBe(0);
    await expect(session.client.webviewEval("document.readyState")).rejects.toThrow();

    await session.client.windowActivate();
    await expect
      .poll(async () => (await session!.client.windowLifecycle()).open, { timeout: 10_000 })
      .toBe(true);
    await expect
      .poll(
        async () => {
          const state = await session!.client.webviewState();
          return state.mounted && state.ready;
        },
        { timeout: 25_000 },
      )
      .toBe(true);
    expect(["interactive", "complete"]).toContain(
      await session.client.webviewEval("document.readyState"),
    );
    expect(
      discoverWebKitHelperPids("Sigo").filter(
        (helper) => helper.name.endsWith("Web Content") && !baselineHelpers.has(helper.pid),
      ).length,
    ).toBeGreaterThan(0);
  });
});
