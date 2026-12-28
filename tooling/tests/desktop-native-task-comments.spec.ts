import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import {
  CREATE_TASK_MUTATION,
  POST_TASK_COMMENT_MUTATION,
  SET_TASK_COMMENT_THREAD_RESOLUTION_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite } from "./account-fixture.ts";
import { cleanUp, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchNativeDesktop } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { expectViewVisible } from "./desktop-native-ui.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Comments of a Task in the WKWebView of the Desktop app (decision 0215): native keys and an input
// method, which a browser test does not go through.

const COMMENTS = `[...document.querySelectorAll('[data-slot="task-comment"]')]`;
const EDITOR = `document.querySelector('[role="textbox"][aria-label="Add a comment"]')`;

function skipWithoutDesktop() {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+.",
  );
  test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
  test.skip(!existsSync(compiledSigo()), "Needs the compiled sigo binary: pnpm build:cli.");
  test.setTimeout(180_000);
}

type Stops = (() => unknown)[];

/** The Desktop app, signed in, with one Task that has a comment. */
async function startDesktopTask(root: string, stops: Stops) {
  chmodSync(root, 0o700);
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const core = await startCore(join(root, "core"), "probe", join(root, "herdr-core", "core.sock"));
  stops.unshift(() => core.stop());
  await seedSinglePaneSpace(core.socketPath, "t7");
  const github = fakeGitHub();
  const site = await startAccountSite({ github });
  stops.unshift(() => site.dispose());
  const downloads = join(root, "downloads");
  mkdirSync(downloads);
  const launch = () =>
    launchNativeDesktop(root, {
      coreSocket: core.socketPath,
      serviceOrigin: site.service.origin.origin,
      daemon: true,
      env: {
        ...desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
        SIGO_AUTOMATION_DOWNLOADS: downloads,
      },
    });
  const desktop = await launch();
  stops.unshift(() => desktop.close());
  await signInNativeDesktop(desktop, site.service, github);

  const { token } = await desktop.client.accountMintJwt(false);
  const created = await site.service.fetch("/v1/workspaces", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
  });
  expect(created.status).toBe(201);
  const workspace = workspaceSchema.parse(await created.json());
  const service = createWorkspaceHttpClient({
    workspaceId: workspace.id,
    serviceOrigin: site.service.origin.origin,
    getToken: () => token,
  });
  const mutate = (type: string, payload: Record<string, unknown>) =>
    service.mutate({ mutationId: crypto.randomUUID(), type, payload });
  await mutate(CREATE_TASK_MUTATION, { id: "pay-click", title: "Fix Safari pay click" });
  await mutate(POST_TASK_COMMENT_MUTATION, {
    id: "first",
    taskId: "pay-click",
    body: "Only Safari 17 is affected.",
    via: "Codex",
  });

  const page = {
    tabId: "task",
    route: `/?workspaces=${workspace.id}&task=PAY-1`,
    title: "PAY-1",
  };
  return { desktop, launch, page, service, mutate, downloads };
}

test("writes a Task comment with native keys and an input method @desktop-native", async () => {
  skipWithoutDesktop();
  const root = mkdtempSync("/tmp/sigo-task-comments-");
  const stops: Stops = [() => rmSync(root, { recursive: true, force: true })];
  try {
    const { desktop, launch, page, service } = await startDesktopTask(root, stops);
    const { client } = desktop;
    await client.webviewOpenTab(page);
    const texts = async () =>
      z
        .array(z.string())
        .parse(
          await client.webviewEval(
            `${COMMENTS}.map((item) => item.querySelector(".sigo-rich-text").textContent)`,
          ),
        );
    const draft = () =>
      client.webviewEval(`[...${EDITOR}.children].map((line) => line.textContent).join("|")`);
    // Until the Web page is mounted, reading it is an error.
    await expect(async () => {
      expect(await texts()).toEqual(["Only Safari 17 is affected."]);
    }).toPass({ timeout: 30_000 });
    expect(await client.webviewEval(`${COMMENTS}[0].textContent`)).toContain("via Codex");

    const place = z.object({ x: z.number(), y: z.number() }).parse(
      await client.webviewEval(`(() => {
        const { left, top, height } = ${EDITOR}.getBoundingClientRect();
        window.keys = [];
        window.addEventListener("keydown", (event) => window.keys.push(event.key));
        return { x: left + 40, y: top + height / 2 };
      })()`),
    );
    expect(await client.call("test.window.clickWebPage", place)).toEqual({ clicked: true });
    await expect.poll(() => client.webviewEval(`document.activeElement === ${EDITOR}`)).toBe(true);

    const compose = (text: string, composing: boolean) =>
      client.call("test.window.composeInWebPage", { text, composing });
    const { focusedPaneId } = await client.layoutSnapshot();
    const press = (command: boolean) =>
      client.call("test.window.keyDown", {
        windowPaneId: focusedPaneId,
        expectedPaneId: "webview",
        text: "\r",
        keyCode: 36,
        command,
      });

    // Text that is still being composed is shown but is not posted, and choosing it adds nothing else.
    await compose("ce shi", true);
    await expect.poll(draft).toBe("ce shi");
    await compose("测试", false);
    await expect.poll(draft).toBe("测试");
    expect(await texts()).toHaveLength(1);

    // Return is a new line.
    await press(false);
    await compose("第二行", false);
    await expect.poll(draft).toBe("测试|第二行");
    expect(await texts()).toHaveLength(1);

    // Command-Return posts, also right after the input method is done, when WebKit reports a Return of
    // its own. Nothing else on the page or in the shell gets the key.
    await client.webviewEval("window.keys.length = 0");
    await press(true);
    await expect.poll(texts).toEqual(["Only Safari 17 is affected.", "测试第二行"]);
    await expect.poll(draft).toBe("");
    expect(await client.webviewEval(`window.keys.includes("Enter")`)).toBe(false);
    expect((await client.webviewState()).activeTabId).toBe("task");

    // The Service has it, once.
    await expect
      .poll(
        async () =>
          JSON.stringify(
            await service.query({
              type: "tasks.getContext",
              payload: { taskId: "pay-click" },
            }),
          ).split("测试").length - 1,
      )
      .toBe(1);
    await client.windowScreenshot({ path: test.info().outputPath("task-comments.png") });

    // What was half written is there again when the app starts the next time.
    await compose("写了一半", false);
    await expect.poll(draft).toBe("写了一半");
    await desktop.close();
    const restarted = await launch();
    stops.unshift(() => restarted.close());
    await restarted.client.webviewOpenTab(page);
    await expect(async () => {
      expect(await restarted.client.webviewEval(`${EDITOR}.textContent`)).toBe("写了一半");
    }).toPass({ timeout: 30_000 });
  } finally {
    await cleanUp(...stops);
  }
});

test("changes a comment, undoes it, and follows a link into a folded thread @desktop-native", async () => {
  skipWithoutDesktop();
  const root = mkdtempSync("/tmp/sigo-task-comments-");
  const stops: Stops = [() => rmSync(root, { recursive: true, force: true })];
  try {
    const { desktop, launch, page, mutate, service } = await startDesktopTask(root, stops);
    const { client } = desktop;
    const say = (id: string, body: string, where: Record<string, string>) =>
      mutate(POST_TASK_COMMENT_MUTATION, { id, body, ...where });
    await say("settled", "Is 17.1 fine?", { taskId: "pay-click" });
    await say("deep", "It is, on every iPad.", { threadId: "settled" });
    await mutate(SET_TASK_COMMENT_THREAD_RESOLUTION_MUTATION, {
      threadId: "settled",
      resolution: { conclusionId: null },
    });
    for (let index = 1; index <= 20; index += 1)
      await say(`more-${index}`, `Finding ${index}.`, { taskId: "pay-click" });
    await client.webviewOpenTab(page);

    const read = (expression: string) => client.webviewEval(expression);
    const article = (id: string) => `document.querySelector('[data-comment-id="${id}"]')`;
    const textOf = (id: string) =>
      read(`${article(id)}?.querySelector(".sigo-rich-text")?.textContent`);
    /** Presses the mouse in the middle of an element, as the window gets it. */
    const click = async (element: string) => {
      const place = z.object({ x: z.number(), y: z.number() }).parse(
        await read(`(() => {
          const element = ${element};
          element.scrollIntoView({ block: "nearest" });
          const { left, top, width, height } = element.getBoundingClientRect();
          return { x: left + width / 2, y: top + height / 2 };
        })()`),
      );
      expect(await client.call("test.window.clickWebPage", place)).toEqual({ clicked: true });
    };
    const menuItem = (name: string) =>
      `[...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent === "${name}")`;
    const choose = async (id: string, name: string) => {
      await click(`${article(id)}.querySelector('[data-slot="task-comment-more"]')`);
      await expect.poll(() => read(`Boolean(${menuItem(name)})`)).toBe(true);
      await click(menuItem(name));
      await expect.poll(() => read(`document.querySelector('[role="menu"]') === null`)).toBe(true);
    };
    const { focusedPaneId } = await client.layoutSnapshot();
    const pressCommand = (text: string, keyCode: number) =>
      client.call("test.window.keyDown", {
        windowPaneId: focusedPaneId,
        expectedPaneId: "webview",
        text,
        keyCode,
        command: true,
      });

    const said = "Only Safari 17 is affected.";
    await expect(async () => {
      expect(await textOf("first")).toBe(said);
    }).toPass({ timeout: 30_000 });
    await click(`${article("first")}.querySelector('[data-slot="task-comment-more"]')`);
    await expect
      .poll(() =>
        read(`[...document.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent)`),
      )
      .toEqual(["Edit", "Copy link", "Copy text", "Resolve thread", "Delete"]);
    await click(menuItem("Edit"));
    await expect
      .poll(() => read(`document.activeElement?.getAttribute("aria-label")`))
      .toBe("Edit comment");
    await client.call("test.window.composeInWebPage", { text: " 仍然如此", composing: false });
    await pressCommand("\r", 36);
    await expect.poll(() => textOf("first")).toBe(`${said} 仍然如此`);
    expect(await read(`${article("first")}.textContent`)).toContain("Edited");

    await choose("more-1", "Delete");
    await expect.poll(() => read(`${article("more-1")} === null`)).toBe(true);
    await pressCommand("z", 6);
    await expect.poll(() => textOf("more-1")).toBe("Finding 1.");

    const line = `document.querySelector('[data-slot="task-comment-resolved"]')`;
    expect(await read(`${line}.getAttribute("aria-expanded")`)).toBe("false");
    await click(line);
    await expect.poll(() => textOf("deep")).toBe("It is, on every iPad.");
    await click(line);
    await expect.poll(() => read(`${article("deep")} === null`)).toBe(true);

    // A link opens the Task at the reply that the fold hides, and the page stays there.
    await client.webviewOpenTab({
      tabId: "link",
      route: `${page.route}&taskComment=settled.deep`,
      title: "PAY-1",
    });
    await expect(async () => {
      expect(await read(`document.activeElement === ${article("deep")}`)).toBe(true);
    }).toPass({ timeout: 30_000 });
    await expect
      .poll(() =>
        read(`(() => {
          const view = document.querySelector('[data-slot="task-detail-scroll"]').getBoundingClientRect();
          const box = ${article("deep")}.getBoundingClientRect();
          return box.top >= view.top && box.bottom <= view.bottom;
        })()`),
      )
      .toBe(true);
    await client.windowScreenshot({ path: test.info().outputPath("task-comment-link.png") });

    // What an agent wrote for its person is new. `Updates` lists it, and the Task opens at it and is read.
    await mutate(CREATE_TASK_MUTATION, { id: "news", title: "Refund flow" });
    for (let index = 1; index <= 20; index += 1)
      await say(`note-${index}`, `Note ${index}.`, { taskId: "news" });
    await say("fresh", "Partial refunds keep the fee.", { taskId: "news", via: "Codex" });
    await say("after", "Noted.", { taskId: "news" });
    const [workspaceRoute = ""] = page.route.split("&");
    await client.webviewOpenTab({
      tabId: "updates",
      route: `${workspaceRoute}&taskView=updates`,
      title: "Payments",
    });
    const rows = `[...document.querySelectorAll('[data-slot="task-row"]')].map((row) => row.querySelector("a").textContent)`;
    await expect(async () => {
      expect(await read(rows)).toEqual([
        expect.stringMatching(/^Refund flow.+ via Codex: Partial refunds keep the fee\.$/),
      ]);
    }).toPass({ timeout: 30_000 });
    await client.windowScreenshot({ path: test.info().outputPath("task-updates.png") });
    await click(`document.querySelector('[data-slot="task-row"] a')`);
    await expect(async () => {
      expect(
        await read(`(() => {
          const view = document.querySelector('[data-slot="task-detail-scroll"]').getBoundingClientRect();
          const line = document.querySelector('[data-slot="task-activity"] [role="separator"]').getBoundingClientRect();
          const box = ${article("fresh")}.getBoundingClientRect();
          return line.top >= view.top && line.bottom <= box.top && box.bottom <= view.bottom;
        })()`),
      ).toBe(true);
    }).toPass({ timeout: 10_000 });
    await client.windowScreenshot({ path: test.info().outputPath("task-comments-unread.png") });
    const unread = async () => {
      const pulled = await service.pull({ sinceSeq: 0 });
      if (pulled.mode !== "snapshot") return undefined;
      return pulled.collections
        .find(({ collection }) => collection === "task_updates")
        ?.items.map((row) => z.object({ id: z.string() }).parse(row).id);
    };
    await expect.poll(unread).toEqual([]);

    // Behind another tab the Task stays unread, although it is there with its full size.
    await client.webviewOpenTab({ tabId: "computers", route: "/", title: "My computers" });
    const behind = `document.querySelector('[data-tab-id="updates"]')`;
    await expect.poll(() => read(`${behind}?.dataset.active`)).toBe("false");
    await say("behind", "Said behind another tab.", { taskId: "news", via: "Codex" });
    await expect
      .poll(() => read(`Boolean(${behind}.querySelector('[data-comment-id="behind"]'))`))
      .toBe(true);
    // Long enough for a reading to arrive, had there been one.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(await unread()).toEqual(["news"]);
    await client.webviewOpenTab({
      tabId: "updates",
      route: String(await read(`${behind}.dataset.route`)),
      title: "Payments",
    });
    await expect.poll(unread).toEqual([]);

    // An agent that mentions its person lights Workspaces, and a card on its page leads there.
    const pulled = await service.pull({ sinceSeq: 0 });
    if (pulled.mode !== "snapshot") throw new Error("Expected a snapshot.");
    const written = pulled.collections.find(({ collection }) => collection === "task_comments");
    const { authorId } = z.object({ authorId: z.string() }).parse(written?.items[0]);
    const you = `[@You](sigo://member/${authorId})`;
    const dot = "navigation-workspaces-count";
    const dotIsGone = () =>
      expect
        .poll(() => client.call("test.ui.visibleIds", {}).then((ids) => JSON.stringify(ids)))
        .not.toContain(dot);
    await dotIsGone();
    await client.webviewOpenTab({ tabId: "updates", route: workspaceRoute, title: "Payments" });
    await expect.poll(() => read(`${article("fresh")} === null`)).toBe(true);
    await say("call", `${you} the refund works.`, { taskId: "news", via: "Codex" });
    const card = `document.querySelector('[data-slot="waiting-mention"]')`;
    await expect.poll(() => read(`${card}?.textContent`)).toContain("the refund works.");
    await expectViewVisible(client, dot);
    await client.windowScreenshot({ path: test.info().outputPath("waiting-mention.png") });
    await click(`${card}.querySelector("button")`);
    await expect.poll(() => read(`${article("call")} !== null`)).toBe(true);
    await dotIsGone();

    // After a new start the app knows it from the Service, before any page is open.
    await say("again", `${you} and the receipt.`, { taskId: "pay-click", via: "Codex" });
    await expectViewVisible(client, dot);
    await desktop.close();
    const restarted = await launch();
    stops.unshift(() => restarted.close());
    await expectViewVisible(restarted.client, dot);
  } finally {
    await cleanUp(...stops);
  }
});

test("attaches files to a comment, and saves one marked as downloaded @desktop-native", async () => {
  skipWithoutDesktop();
  const root = mkdtempSync("/tmp/sigo-task-comments-");
  const stops: Stops = [() => rmSync(root, { recursive: true, force: true })];
  try {
    const { desktop, page, downloads } = await startDesktopTask(root, stops);
    const { client } = desktop;
    const read = (expression: string) => client.webviewEval(expression);
    await client.webviewOpenTab(page);
    await expect(async () => {
      expect(await read(`${EDITOR} !== null`)).toBe(true);
    }).toPass({ timeout: 30_000 });

    await read(`(async () => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 520, height: 264 });
      canvas.getContext("2d").fillRect(20, 20, 200, 40);
      const image = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      const data = new DataTransfer();
      data.items.add(new File([image], "ipad.png", { type: "image/png" }));
      data.items.add(new File(["trace"], "trace.command", { type: "text/x-sh" }));
      ${EDITOR}.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
    })()`);
    const rows = `[...document.querySelectorAll('[aria-label="Attached files"] li')]`;
    await expect
      .poll(() => read(`${rows}.map((row) => row.textContent)`))
      .toEqual(["ipad.png", "trace.command5 B"]);
    const click = async (element: string) => {
      const place = z.object({ x: z.number(), y: z.number() }).parse(
        await read(`(() => {
          const element = ${element};
          element.scrollIntoView({ block: "nearest" });
          const { left, top, width, height } = element.getBoundingClientRect();
          return { x: left + width / 2, y: top + height / 2 };
        })()`),
      );
      expect(await client.call("test.window.clickWebPage", place)).toEqual({ clicked: true });
    };
    await click(
      `[...document.querySelectorAll('[data-slot="comment-composer"] button')].find((item) => item.textContent.startsWith("Comment"))`,
    );
    const file = `document.querySelector('[data-slot="comment-file"]')`;
    await expect.poll(() => read(`${file} !== null`)).toBe(true);
    await expect
      .poll(() => read(`document.querySelector('[data-slot="comment-image"] img')?.naturalWidth`))
      .toBe(520);
    await client.windowScreenshot({ path: test.info().outputPath("task-comment-files.png") });

    const saved = join(downloads, "trace.command");
    writeFileSync(saved, "what was there before");
    await click(file);
    await expect.poll(() => existsSync(saved) && readFileSync(saved, "utf8")).toBe("trace");
    // macOS asks before it runs what came from somebody else.
    const mark = () => execFileSync("/usr/bin/xattr", ["-l", saved], { encoding: "utf8" });
    await expect.poll(mark).toMatch(/com\.apple\.quarantine: 0083;[0-9a-f]+;Sigo;/);
    // The page is still there.
    expect(await read(`${file} !== null`)).toBe(true);
  } finally {
    await cleanUp(...stops);
  }
});
