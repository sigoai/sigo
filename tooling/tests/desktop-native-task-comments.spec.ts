import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import {
  CREATE_TASK_MUTATION,
  POST_TASK_COMMENT_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite } from "./account-fixture.ts";
import { cleanUp, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchNativeDesktop } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Comments of a Task in the WKWebView of the Desktop app (decision 0215): native keys and an input
// method, which a browser test does not go through.

const COMMENTS = `[...document.querySelectorAll('[data-slot="task-comment"]')]`;
const EDITOR = `document.querySelector('[role="textbox"][aria-label="Add a comment"]')`;

test("writes a Task comment with native keys and an input method @desktop-native", async () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+.",
  );
  test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
  test.skip(!existsSync(compiledSigo()), "Needs the compiled sigo binary: pnpm build:cli.");
  test.setTimeout(180_000);

  const root = mkdtempSync("/tmp/sigo-task-comments-");
  const stops: (() => unknown)[] = [() => rmSync(root, { recursive: true, force: true })];
  try {
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const core = await startCore(
      join(root, "core"),
      "probe",
      join(root, "herdr-core", "core.sock"),
    );
    stops.unshift(() => core.stop());
    await seedSinglePaneSpace(core.socketPath, "t7");
    const github = fakeGitHub();
    const site = await startAccountSite({ github });
    stops.unshift(() => site.dispose());
    const launch = () =>
      launchNativeDesktop(root, {
        coreSocket: core.socketPath,
        serviceOrigin: site.service.origin.origin,
        daemon: true,
        env: desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
      });
    const desktop = await launch();
    stops.unshift(() => desktop.close());
    const { client } = desktop;
    await signInNativeDesktop(desktop, site.service, github);

    const { token } = await client.accountMintJwt(false);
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
