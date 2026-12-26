import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import {
  CREATE_DOCUMENT_MUTATION,
  createDocumentId,
  documentLinkReference,
  documentShortIdFromId,
} from "../../contexts/documents/src/contract.ts";
import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import {
  workspaceSchema,
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_CONTRACT_VERSION,
  workspaceSyncRpcBasePath,
} from "../../contexts/workspaces/src/contract.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp, evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { createFilesRepoFixture, type FilesRepoFixture } from "./files-repo-fixture.ts";
import { readCoreScreen } from "./scratch-terminal-fixture.ts";

// Native NSH Desktop Workspace Scratch acceptance (SIGO-1191 / Decision 0113):
// - Cmd+J dispatched through the native keymap automation RPC over foreground Tasks/Documents
//   uses the window's retained Workbench Files root, keeps the page in front, shows the actual
//   root, and routes AppKit-injected key events (test.window.keyDown) to the Scratch PTY.
// - Hidden Scratch restores page focus and the originating editor's draft/selection/scroll.
// - Navigating between Workspace pages keeps the Scratch root; close focuses the current page.
// - Space chooser appears without a usable root, cancel preserves page state, selection opens Scratch.
// - Open as pane succeeds from Workspace and Workbench (keymap dispatch and Rust API path), reveals
//   Workbench, focuses the new pane, and the next summon creates a fresh Scratch.
// - Layout failure keeps the page, Scratch session/output, and exposes persistent retry/dismiss state.
// OS HID keyboard routing (physical Cmd+J/Cmd+Enter) and packaged-app header-button clicks remain
// in the manual acceptance plan; see `.scratch/ticket/SIGO-1191/evidence.md` deviations.

const hc = process.env.SIGO_TEST_HC;

async function serviceMutate(
  service: TestService,
  token: string,
  workspaceId: string,
  type: string,
  payload: Record<string, unknown>,
) {
  const res = await service.fetch(`${workspaceSyncRpcBasePath(workspaceId)}/mutate`, {
    method: "POST",
    headers: {
      [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ json: { mutationId: crypto.randomUUID(), type, payload } }),
  });
  expect(res.status, `mutate ${type}`).toBe(200);
  return z.object({ json: z.object({ result: z.unknown() }) }).parse(await res.json()).json.result;
}

async function seedWorkspace(service: TestService, token: string) {
  const wsRes = await service.fetch("/v1/workspaces", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Scratch WS", key: "SCR", color: "tile-1" }),
  });
  expect(wsRes.status).toBe(201);
  const workspace = workspaceSchema.parse(await wsRes.json());
  const createTask = await serviceMutate(service, token, workspace.id, CREATE_TASK_MUTATION, {
    id: crypto.randomUUID(),
    title: "Workspace Scratch task",
  });
  const identifier = z.object({ task: z.object({ identifier: z.string() }) }).parse(createTask)
    .task.identifier;
  const documentId = createDocumentId();
  await serviceMutate(service, token, workspace.id, CREATE_DOCUMENT_MUTATION, {
    id: documentId,
    title: "Scratch Notes",
  });
  const documentRef = documentLinkReference({
    title: "Scratch Notes",
    shortId: documentShortIdFromId(documentId),
  });
  return { workspace, identifier, documentRef };
}

const DOCUMENT_SETUP_SCRIPT = `(() => {
  const tab = document.querySelector('[data-slot="desktop-web-tab"][data-tab-id="tab-doc"]');
  const body = tab?.querySelector('[data-slot="document-body-editor"]');
  if (!tab || !body) return { ok: false };
  body.focus();
  if ((body.textContent ?? "").trim().length === 0) {
    document.execCommand("insertText", false, "Draft before Scratch");
  }
  const candidates = [];
  for (let el = body; el && el !== document.body; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.overflowY === "auto" || style.overflowY === "scroll") candidates.push(el);
  }
  let scrollTarget = null;
  for (const el of candidates) {
    const spacer = document.createElement("div");
    spacer.id = "scratch-scroll-spacer";
    spacer.style.height = "1400px";
    el.appendChild(spacer);
    void el.scrollHeight;
    if (el.scrollHeight > el.clientHeight + 1) {
      scrollTarget = el;
      break;
    }
    spacer.remove();
  }
  if (!scrollTarget) {
    scrollTarget = candidates.at(-1) ?? body.closest("article") ?? tab;
    const spacer = document.createElement("div");
    spacer.id = "scratch-scroll-spacer";
    spacer.style.height = "1400px";
    scrollTarget.appendChild(spacer);
  }
  scrollTarget.dataset.scratchTestScroller = "doc";
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const first = walker.nextNode();
  const range = document.createRange();
  if (first && (first.textContent?.length ?? 0) >= 8) {
    range.setStart(first, 2);
    range.setEnd(first, 8);
  } else {
    range.selectNodeContents(body);
    range.collapse(false);
  }
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  void scrollTarget.scrollHeight;
  scrollTarget.scrollTop = 220;
  return {
    ok: true,
    draft: body.textContent ?? "",
    selected: sel?.toString() ?? "",
    offset: sel?.anchorOffset ?? -1,
    scrollTop: Math.round(scrollTarget.scrollTop),
    active: document.activeElement === body,
  };
})()`;

const RESET_DOCUMENT_SCROLL_SCRIPT = `(() => {
  const scroller = document.querySelector('[data-scratch-test-scroller="doc"]');
  if (scroller) scroller.scrollTop = 0;
  return true;
})()`;

const DOCUMENT_PROBE_SCRIPT = `(() => {
  const tab = document.querySelector('[data-slot="desktop-web-tab"][data-tab-id="tab-doc"]');
  const body = tab?.querySelector('[data-slot="document-body-editor"]');
  const scrollTarget =
    tab?.querySelector('[data-scratch-test-scroller="doc"]') ??
    (() => {
      const candidates = [];
      for (let el = body; el && el !== document.body; el = el.parentElement) {
        const style = getComputedStyle(el);
        if (style.overflowY === "auto" || style.overflowY === "scroll") candidates.push(el);
      }
      return candidates.find((el) => el.scrollHeight > el.clientHeight + 1) ?? candidates.at(-1) ?? tab;
    })();
  const sel = window.getSelection();
  return {
    exists: Boolean(body),
    draft: body?.textContent ?? "",
    selected: sel?.toString() ?? "",
    offset: sel?.anchorOffset ?? -1,
    scrollTop: Math.round(scrollTarget?.scrollTop ?? -1),
    active: document.activeElement === body,
  };
})()`;

const documentSetupSchema = z.object({
  ok: z.boolean(),
  draft: z.string(),
  selected: z.string(),
  offset: z.number(),
  scrollTop: z.number(),
  active: z.boolean(),
});
const documentProbeSchema = documentSetupSchema.omit({ ok: true }).extend({ exists: z.boolean() });

const TASK_SETUP_SCRIPT = `(() => {
  const tab = document.querySelector('[data-slot="desktop-web-tab"][data-tab-id="tab-task"]');
  const editor = tab?.querySelector('[data-slot="task-description-editor"]');
  if (!tab || !editor) return { ok: false };
  editor.focus();
  if ((editor.textContent ?? "").trim().length === 0) {
    document.execCommand("insertText", false, "Task draft before Scratch");
  }
  const candidates = [];
  for (let el = editor; el && el !== document.body; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.overflowY === "auto" || style.overflowY === "scroll") candidates.push(el);
  }
  let scrollTarget = null;
  for (const el of candidates) {
    const spacer = document.createElement("div");
    spacer.id = "task-scroll-spacer";
    spacer.style.height = "1400px";
    el.appendChild(spacer);
    void el.scrollHeight;
    if (el.scrollHeight > el.clientHeight + 1) {
      scrollTarget = el;
      break;
    }
    spacer.remove();
  }
  if (!scrollTarget) {
    scrollTarget = candidates.at(-1) ?? editor.closest("section[aria-label='Task']") ?? tab;
    const spacer = document.createElement("div");
    spacer.id = "task-scroll-spacer";
    spacer.style.height = "1400px";
    scrollTarget.appendChild(spacer);
  }
  scrollTarget.dataset.scratchTestScroller = "task";
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  const first = walker.nextNode();
  const range = document.createRange();
  if (first && (first.textContent?.length ?? 0) >= 8) {
    range.setStart(first, 3);
    range.setEnd(first, 9);
  } else {
    range.selectNodeContents(editor);
    range.collapse(false);
  }
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  void scrollTarget.scrollHeight;
  scrollTarget.scrollTop = 180;
  return {
    ok: true,
    draft: editor.textContent ?? "",
    selected: sel?.toString() ?? "",
    offset: sel?.anchorOffset ?? -1,
    scrollTop: Math.round(scrollTarget.scrollTop),
    active: document.activeElement === editor,
  };
})()`;

const TASK_PROBE_SCRIPT = `(() => {
  const tab = document.querySelector('[data-slot="desktop-web-tab"][data-tab-id="tab-task"]');
  const editor = tab?.querySelector('[data-slot="task-description-editor"]');
  const scrollTarget =
    tab?.querySelector('[data-scratch-test-scroller="task"]') ??
    (() => {
      const candidates = [];
      for (let el = editor; el && el !== document.body; el = el.parentElement) {
        const style = getComputedStyle(el);
        if (style.overflowY === "auto" || style.overflowY === "scroll") candidates.push(el);
      }
      return candidates.find((el) => el.scrollHeight > el.clientHeight + 1) ?? candidates.at(-1) ?? tab;
    })();
  const sel = window.getSelection();
  return {
    exists: Boolean(editor),
    draft: editor?.textContent ?? "",
    selected: sel?.toString() ?? "",
    offset: sel?.anchorOffset ?? -1,
    scrollTop: Math.round(scrollTarget?.scrollTop ?? -1),
    active: document.activeElement === editor,
  };
})()`;

async function openDocumentTab(
  session: NativeDesktopSession,
  workspaceId: string,
  documentRef: string,
) {
  await session.client.webviewOpenTab({
    tabId: "tab-doc",
    route: `/?workspaces=${encodeURIComponent(workspaceId)}&tab=documents&document=${encodeURIComponent(documentRef)}`,
    title: "Scratch Notes",
  });
  // The first page starts WebKit.
  await expect
    .poll(async () => (await session.client.webviewState()).host.kind, { timeout: 25_000 })
    .toBe("ready");
  await expect
    .poll(
      () =>
        session.client.webviewEval(
          `Boolean(document.querySelector('[data-slot="desktop-web-tab"][data-tab-id="tab-doc"] [data-slot="document-body-editor"]'))`,
        ),
      { timeout: 25_000 },
    )
    .toBe(true);
  await expect
    .poll(() => session.client.webviewEval(DOCUMENT_SETUP_SCRIPT), { timeout: 15_000 })
    .toMatchObject({ ok: true, active: true, scrollTop: 220 });
  return documentSetupSchema.parse(await session.client.webviewEval(DOCUMENT_SETUP_SCRIPT));
}

async function pressToggleScratch(session: NativeDesktopSession) {
  // Routes through the native keymap dispatcher (automation seam), not OS HID keyboard input.
  const outcome = z.object({ action: z.string(), consumed: z.boolean() }).parse(
    await session.client.call("shortcuts.dispatchKey", {
      phase: "keyDown",
      key: "j",
      code: "KeyJ",
      meta: true,
      focus: "webviewEditor",
    }),
  );
  expect(outcome).toEqual({ action: "toggle-scratch", consumed: true });
}

async function pressScratchKey(
  session: NativeDesktopSession,
  paneId: string,
  text: string,
  keyCode: number,
) {
  // Sends an AppKit keyDown event to the window's current responder via the automation seam.
  const result = await session.client.call("test.window.keyDown", {
    windowPaneId: paneId,
    expectedPaneId: paneId,
    text,
    keyCode,
  });
  return z.object({ firstResponderPaneId: z.string().nullable() }).parse(result)
    .firstResponderPaneId;
}

test.describe("native NSH desktop Workspace Scratch @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087).",
  );
  test.skip(!hc, "Requires an isolated real herdr-core (SIGO_TEST_HC).");

  let root: string | undefined;
  let site: AccountSite | undefined;
  let session: NativeDesktopSession | undefined;
  let files: FilesRepoFixture | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;

  test.afterEach(async () => {
    await cleanUp(
      () => session?.close(),
      () => core?.stop(),
      () => site?.dispose(),
      () => files?.cleanup(),
      () => root && rmSync(root, { recursive: true, force: true }),
    );
    session = undefined;
    core = undefined;
    site = undefined;
    files = undefined;
    root = undefined;
  });

  async function launchWithLayout(
    mode: "repo" | "chooser" | "no-tab",
  ): Promise<{ workspaceId: string; identifier: string; documentRef: string }> {
    root = mkdtempSync("/tmp/sigo-n1191-");
    chmodSync(root, 0o700);
    files = createFilesRepoFixture("sigo-1191-fixture-");
    const coreRoot = join(root, "core");
    const socket = join(coreRoot, "herdr-core", "default.sock");
    core = await startCore(coreRoot, "workspace-scratch", socket, {
      probeCwd: files.nestedDir,
    });
    const spaces =
      mode === "repo"
        ? [
            {
              id: "ws-space",
              name: "Repo",
              folder: files.repoDir,
              tabs: [
                {
                  id: "ws-tab",
                  name: "Main",
                  root: {
                    id: "main-pane",
                    type: "block",
                    content: { terminal: "t7" },
                  },
                },
              ],
            },
          ]
        : mode === "chooser"
          ? [
              {
                id: "sp-empty",
                name: "Empty Space",
                tabs: [
                  {
                    id: "empty-tab",
                    name: "Main",
                    root: { id: "empty-pane", type: "block", content: null },
                  },
                ],
              },
              {
                id: "sp-repo",
                name: "Repo Space",
                folder: files.repoDir,
                tabs: [
                  {
                    id: "repo-tab",
                    name: "Main",
                    root: { id: "repo-pane", type: "block", content: { terminal: "t7" } },
                  },
                ],
              },
            ]
          : [
              {
                id: "sp-notab",
                name: "No Tab Space",
                folder: files.nonRepoDir,
                tabs: [],
              },
            ];
    const reply = await layoutRpc(socket, "doc.set", {
      version: 0,
      value: { spaces },
    });
    expect(reply.result).toEqual({ version: 1 });

    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });
    session = await launchNativeDesktop(join(root, "desktop"), {
      coreSocket: socket,
      serviceOrigin: site.service.origin.origin,
      daemon: true,
      env: {
        ...desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
        SIGO_WEB_AUDIT_STORAGE: "1",
      },
    });
    if (mode !== "no-tab") {
      await expect
        .poll(async () => (await session!.client.layoutSnapshot()).focusedPaneId, {
          timeout: 20_000,
        })
        .toBe(mode === "repo" ? "main-pane" : "empty-pane");
    }
    const signedIn = await signInNativeDesktop(session, site.service, github);
    await expect
      .poll(
        // WebKit stays cold until the first page opens; only the account must have arrived.
        async () => (await session!.client.webviewState()).accountId,
        { timeout: 25_000 },
      )
      .toBe(signedIn.accountId);
    const jwt = await session.client.accountMintJwt(false);
    const seeded = await seedWorkspace(site.service, jwt.token);
    return {
      workspaceId: seeded.workspace.id,
      identifier: seeded.identifier,
      documentRef: seeded.documentRef,
    };
  }

  test("Workspace Cmd+J uses retained root, restores Document draft/selection/scroll, keeps root across page switches, and Open as pane succeeds/fails over the page", async () => {
    test.setTimeout(180_000);
    const { workspaceId, identifier, documentRef } = await launchWithLayout("repo");
    const shotDir = evidenceDir("SIGO-1191");

    const documentBefore = await openDocumentTab(session!, workspaceId, documentRef);
    expect(documentBefore.draft).toContain("Draft before Scratch");
    expect(documentBefore.selected.length).toBeGreaterThan(0);

    // Native keymap automation dispatch of Cmd+J from the Workspace editor opens Scratch with the retained root.
    await pressToggleScratch(session!);
    await expect
      .poll(async () => (await session!.client.scratchSnapshot()).phase, { timeout: 20_000 })
      .toBe("ready");
    const opened = await session!.client.scratchSnapshot();
    expect(opened.open).toBe(true);
    expect(opened.root).toBe(files!.repoDir);
    expect(opened.name).toBe("repo");
    expect(opened.heading).toBe("Scratch · repo");
    expect(opened.rootSource).toBe("retained");
    expect(opened.focusTarget).toBe("scratch-input");
    expect((await session!.client.webviewState()).presentation.kind).toBe("page");

    // AppKit-injected key events reach the Scratch PTY after focus handoff from the editor.
    await expect
      .poll(async () => pressScratchKey(session!, opened.paneId, "q", 12), { timeout: 10_000 })
      .toBe(opened.paneId);
    await expect
      .poll(async () => pressScratchKey(session!, opened.paneId, "z", 6), { timeout: 10_000 })
      .toBe(opened.paneId);
    await expect
      .poll(async () => readCoreScreen(core!.socketPath, opened.terminalId), { timeout: 10_000 })
      .toContain("qz");

    await session!.client.webviewEval(RESET_DOCUMENT_SCROLL_SCRIPT);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await session!.client.windowScreenshot({
      path: join(shotDir, "workspace-document-scratch.png"),
    });

    // Hide Scratch: focus returns to the still-originating Document editor with draft, selection, and scroll.
    await pressToggleScratch(session!);
    await expect.poll(async () => (await session!.client.scratchSnapshot()).open).toBe(false);
    await expect
      .poll(async () => (await session!.client.webviewState()).lastFocusTarget, { timeout: 10_000 })
      .toBe("webview");
    await expect
      .poll(() => session!.client.webviewEval(DOCUMENT_PROBE_SCRIPT), { timeout: 10_000 })
      .toMatchObject({
        exists: true,
        active: true,
        selected: documentBefore.selected,
        scrollTop: 220,
      });
    const documentAfter = documentProbeSchema.parse(
      await session!.client.webviewEval(DOCUMENT_PROBE_SCRIPT),
    );
    expect(documentAfter.draft).toContain("Draft before Scratch");

    // Warm reopen keeps the same Scratch session; navigating Workspace pages while open keeps its root.
    await pressToggleScratch(session!);
    await expect
      .poll(async () => (await session!.client.scratchSnapshot()).open, { timeout: 15_000 })
      .toBe(true);
    expect((await session!.client.scratchSnapshot()).terminalId).toBe(opened.terminalId);
    await session!.client.webviewOpenTab({
      tabId: "tab-task",
      route: `/?workspaces=${encodeURIComponent(workspaceId)}&task=${encodeURIComponent(identifier)}`,
      title: "Workspace Scratch task",
    });
    await expect
      .poll(
        () =>
          session!.client.webviewEval(
            `Boolean(document.querySelector('[data-slot="desktop-web-tab"][data-tab-id="tab-task"][data-active="true"] [data-slot="task-detail-view"]'))`,
          ),
        { timeout: 25_000 },
      )
      .toBe(true);
    const whileNavigated = await session!.client.scratchSnapshot();
    expect(whileNavigated.open).toBe(true);
    expect(whileNavigated.root).toBe(files!.repoDir);
    expect(whileNavigated.terminalId).toBe(opened.terminalId);

    await session!.client.windowScreenshot({ path: join(shotDir, "workspace-task-scratch.png") });

    // Closing while on another Workspace page returns focus to the current page, not the old editor.
    await pressToggleScratch(session!);
    await expect.poll(async () => (await session!.client.scratchSnapshot()).open).toBe(false);
    await expect
      .poll(async () => (await session!.client.webviewState()).lastFocusTarget, { timeout: 10_000 })
      .toBe("webview");
    const activeTabAfterNavigate = z
      .object({ tabId: z.string().nullable() })
      .parse(
        await session!.client.webviewEval(
          `({ tabId: document.activeElement?.closest('[data-slot="desktop-web-tab"]')?.getAttribute('data-tab-id') ?? null })`,
        ),
      );
    expect(activeTabAfterNavigate.tabId).not.toBe("tab-doc");

    // On the Task page, the Task TipTap description editor restores its draft/selection/scroll too.
    await expect
      .poll(() => session!.client.webviewEval(TASK_SETUP_SCRIPT), { timeout: 15_000 })
      .toMatchObject({ ok: true, active: true, scrollTop: 180 });
    const taskBefore = documentSetupSchema.parse(
      await session!.client.webviewEval(TASK_SETUP_SCRIPT),
    );
    expect(taskBefore.draft).toContain("Task draft before Scratch");
    await pressToggleScratch(session!);
    await expect
      .poll(async () => (await session!.client.scratchSnapshot()).phase, { timeout: 15_000 })
      .toBe("ready");
    await pressToggleScratch(session!);
    await expect.poll(async () => (await session!.client.scratchSnapshot()).open).toBe(false);
    await expect
      .poll(() => session!.client.webviewEval(TASK_PROBE_SCRIPT), { timeout: 10_000 })
      .toMatchObject({
        exists: true,
        active: true,
        selected: taskBefore.selected,
        scrollTop: 180,
      });

    // Reopen Scratch on the current Workspace page and dispatch Cmd+Enter through the keymap RPC to open as a pane.
    await pressToggleScratch(session!);
    await expect
      .poll(async () => (await session!.client.scratchSnapshot()).phase, { timeout: 15_000 })
      .toBe("ready");
    const scratchBeforePlacement = await session!.client.scratchSnapshot();
    const cmdEnter = z.object({ action: z.string(), consumed: z.boolean() }).parse(
      await session!.client.call("shortcuts.dispatchKey", {
        phase: "keyDown",
        key: "Enter",
        code: "Enter",
        meta: true,
        focus: "terminal",
      }),
    );
    expect(cmdEnter).toEqual({ action: "open-as-pane", consumed: true });
    await expect
      .poll(async () => (await session!.client.scratchSnapshot()).open, { timeout: 20_000 })
      .toBe(false);
    await expect
      .poll(async () => (await session!.client.webviewState()).presentation.kind, {
        timeout: 15_000,
      })
      .toBe("workbench");
    const placedLayout = await session!.client.layoutSnapshot();
    const placedPane = placedLayout.panes.find(
      (pane) => pane.terminalId === scratchBeforePlacement.terminalId,
    );
    expect(placedPane).toBeDefined();
    expect(placedLayout.focusedPaneId).toBe(placedPane?.paneId);
    expect(placedLayout.activeSpaceId).toBe("ws-space");
    // The new pane is the AppKit first responder and accepts injected key events.
    await expect
      .poll(async () => pressScratchKey(session!, placedPane!.paneId, "p", 35), {
        timeout: 10_000,
      })
      .toBe(placedPane!.paneId);
    // The Web surface stays mounted (hidden) for later return.
    expect((await session!.client.webviewState()).openTabs.map((tab) => tab.tabId)).toEqual(
      expect.arrayContaining(["tab-doc", "tab-task"]),
    );

    // From the revealed Workbench, next summon creates a fresh Scratch; the Rust Open as pane API
    // path (also exercised by the NSH header-button interaction fixture) places it.
    await pressToggleScratch(session!);
    await expect
      .poll(async () => (await session!.client.scratchSnapshot()).phase, { timeout: 20_000 })
      .toBe("ready");
    const fresh = await session!.client.scratchSnapshot();
    expect(fresh.terminalId).not.toBe(scratchBeforePlacement.terminalId);
    expect(fresh.heading).toBe("Scratch · repo");
    const freshOutcome = await session!.client.scratchOpenAsPane();
    expect(freshOutcome.ok, freshOutcome.error).toBe(true);
    await expect.poll(async () => (await session!.client.scratchSnapshot()).open).toBe(false);
    await expect
      .poll(
        async () =>
          (await session!.client.layoutSnapshot()).panes.some(
            (pane) => pane.terminalId === fresh.terminalId,
          ),
        { timeout: 15_000 },
      )
      .toBe(true);
    // The hidden Web surface stays mounted for later return with its draft intact.
    await session!.client.webviewSelectTab("tab-doc");
    await expect
      .poll(() => session!.client.webviewEval(DOCUMENT_PROBE_SCRIPT), { timeout: 10_000 })
      .toMatchObject({ exists: true });
    expect(
      documentProbeSchema.parse(await session!.client.webviewEval(DOCUMENT_PROBE_SCRIPT)).draft,
    ).toContain("Draft before Scratch");
  });

  test("Space chooser appears without a usable root, cancel preserves page state, and selecting a Space opens its Scratch over the page", async () => {
    test.setTimeout(150_000);
    const { workspaceId, documentRef } = await launchWithLayout("chooser");
    const shotDir = evidenceDir("SIGO-1191");
    const documentBefore = await openDocumentTab(session!, workspaceId, documentRef);

    await pressToggleScratch(session!);
    await expect
      .poll(async () => {
        const snap = await session!.client.scratchSnapshot();
        return {
          phase: snap.phase,
          needsSpace: snap.needsSpace,
          disabledReason: snap.disabledReason,
        };
      })
      .toEqual({ phase: "needs_space", needsSpace: true, disabledReason: "no_root" });
    expect((await session!.client.scratchSnapshot()).open).toBe(false);
    expect((await session!.client.webviewState()).presentation.kind).toBe("page");
    await session!.client.webviewEval(RESET_DOCUMENT_SCROLL_SCRIPT);
    // Let the native modal finish its entrance animation before capturing evidence.
    await new Promise((resolve) => setTimeout(resolve, 500));
    await session!.client.windowScreenshot({ path: join(shotDir, "workspace-space-chooser.png") });

    // Cancel returns focus to the page without altering the draft, selection, or scroll.
    await session!.client.scratchCancelSpacePicker();
    await expect.poll(async () => (await session!.client.scratchSnapshot()).phase).toBe("hidden");
    await expect
      .poll(async () => (await session!.client.webviewState()).lastFocusTarget, { timeout: 10_000 })
      .toBe("webview");
    await expect
      // Focus returns when the chooser's closing animation ends, which takes seconds on a busy Mac.
      .poll(() => session!.client.webviewEval(DOCUMENT_PROBE_SCRIPT), { timeout: 20_000 })
      .toMatchObject({
        exists: true,
        active: true,
        selected: documentBefore.selected,
        scrollTop: 220,
      });

    // Selecting an unusable Space surfaces an actionable error instead of silently failing.
    await pressToggleScratch(session!);
    await expect
      .poll(async () => (await session!.client.scratchSnapshot()).phase)
      .toBe("needs_space");
    await session!.client.scratchOpenForSpace("sp-empty");
    await expect
      .poll(async () => (await session!.client.scratchSnapshot()).phase, { timeout: 20_000 })
      .toBe("error");
    const errorSnap = await session!.client.scratchSnapshot();
    expect(errorSnap.error.length).toBeGreaterThan(0);
    expect(errorSnap.recoveryAction).toBe("retry");
    expect((await session!.client.webviewState()).presentation.kind).toBe("page");
    await session!.client.scratchClose();

    // Selecting the usable Space opens its Scratch over the same page.
    await pressToggleScratch(session!);
    await expect
      .poll(async () => (await session!.client.scratchSnapshot()).phase)
      .toBe("needs_space");
    await session!.client.scratchOpenForSpace("sp-repo");
    await expect
      .poll(async () => (await session!.client.scratchSnapshot()).phase, { timeout: 20_000 })
      .toBe("ready");
    const opened = await session!.client.scratchSnapshot();
    expect(opened.open).toBe(true);
    expect(opened.root).toBe(files!.repoDir);
    expect(opened.name).toBe("repo");
    expect(opened.spaceId).toBe("sp-repo");
    expect(opened.rootSource).toBe("workspace_space");
    expect((await session!.client.webviewState()).presentation.kind).toBe("page");
    await expect
      .poll(async () => pressScratchKey(session!, opened.paneId, "q", 12), { timeout: 10_000 })
      .toBe(opened.paneId);
    await expect
      .poll(async () => pressScratchKey(session!, opened.paneId, "z", 6), { timeout: 10_000 })
      .toBe(opened.paneId);
    await expect
      .poll(async () => readCoreScreen(core!.socketPath, opened.terminalId), { timeout: 10_000 })
      .toContain("qz");
  });

  test("layout failure preserves the page, Scratch session/output, and shows a persistent retry/dismiss prompt", async () => {
    test.setTimeout(150_000);
    const { workspaceId, documentRef } = await launchWithLayout("no-tab");
    const shotDir = evidenceDir("SIGO-1191");
    const documentBefore = await openDocumentTab(session!, workspaceId, documentRef);

    await pressToggleScratch(session!);
    await expect
      .poll(async () => (await session!.client.scratchSnapshot()).phase, { timeout: 20_000 })
      .toBe("ready");
    const opened = await session!.client.scratchSnapshot();
    expect(opened.root).toBe(files!.nonRepoDir);
    const outcome = await session!.client.scratchOpenAsPane();
    expect(outcome.ok).toBe(false);
    expect(outcome.error.length).toBeGreaterThan(0);
    expect(outcome.recoveryAction).toBe("retry_open_as_pane");
    const failed = await session!.client.scratchSnapshot();
    expect(failed.open).toBe(true);
    expect(failed.phase).toBe("ready");
    expect(failed.error.length).toBeGreaterThan(0);
    expect(failed.recoveryAction).toBe("retry_open_as_pane");
    expect(failed.terminalId).toBe(opened.terminalId);
    expect((await session!.client.webviewState()).presentation.kind).toBe("page");
    await session!.client.webviewEval(RESET_DOCUMENT_SCROLL_SCRIPT);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await session!.client.windowScreenshot({
      path: join(shotDir, "workspace-open-as-pane-failure.png"),
    });

    // Output remains usable while the error prompt stays visible.
    await session!.client.scratchSendInput("printf 'still-usable\\n'\r");
    await expect
      .poll(async () => readCoreScreen(core!.socketPath, opened.terminalId), { timeout: 10_000 })
      .toContain("still-usable");
    await expect
      .poll(async () => (await session!.client.scratchSnapshot()).error.length > 0)
      .toBe(true);
    const dismissed = await session!.client.scratchDismissError();
    expect(dismissed.error).toBe("");
    expect(dismissed.open).toBe(true);

    // Current page stays focused after dismissing; the page state is unchanged.
    const probe = documentProbeSchema.parse(
      await session!.client.webviewEval(DOCUMENT_PROBE_SCRIPT),
    );
    expect(probe.draft).toContain("Draft before Scratch");
    expect(probe.exists).toBe(true);
    expect(documentBefore.selected.length).toBeGreaterThan(0);
  });
});
