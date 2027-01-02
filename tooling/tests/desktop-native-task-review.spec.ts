import { mkdtempSync, rmSync } from "node:fs";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { signInOnWeb } from "../../apps/server/test/web-sign-in.ts";
import { cleanUp } from "./core-fixture.ts";
import {
  skipWithoutDesktop,
  startDesktopWorkspace,
  type Stops,
} from "./desktop-native-workspace-fixture.ts";
import {
  deliveries,
  expectPictureFits,
  ITEMS,
  largePicture,
  PICTURE_IN_VIEWER,
  TALL,
  WIDE,
} from "./task-review-fixture.ts";

// The page of a Task in the WKWebView of the Desktop app (Design Decision 0273): what WebKit lays out and scrolls, native
// keys, and an input method, which a browser test does not go through.

const TITLE = "\u4fee\u590d Safari \u652f\u4ed8\u6309\u94ae";
const ABOUT = [
  "\u5728 Safari 17 \u91cc\u70b9\u51fb\u652f\u4ed8\u6309\u94ae\u6ca1\u6709\u53cd\u5e94\u3002",
  "Customers on Safari cannot pay.",
  "## Done when",
].join("\n\n");
const CARD = `document.querySelector('[data-slot="task-review-card"]')`;
const SCROLLER = `document.querySelector('[data-slot="task-detail-scroll"]')`;
const ROWS = `[...document.querySelectorAll('[data-slot="task-description-editor"] li')]`;
const KEYS = {
  enter: ["\r", 36],
  escape: ["\u001b", 53],
  back: ["\u007f", 51],
} as const;

test("reads and reviews a Task with native keys and an input method @desktop-native", async () => {
  skipWithoutDesktop();
  const root = mkdtempSync("/tmp/sigo-task-review-");
  const stops: Stops = [() => rmSync(root, { recursive: true, force: true })];
  try {
    const { desktop, site, github, service, workspace } = await startDesktopWorkspace(root, stops);
    const { client } = desktop;
    // Only a session of a person links a computer.
    const sessionToken = await signInOnWeb(site.service, github);
    const { user } = z
      .object({ user: z.object({ id: z.string(), name: z.string(), email: z.string() }) })
      .parse(
        await (
          await site.service.fetch("/api/auth/get-session", {
            headers: { Authorization: `Bearer ${sessionToken}` },
          })
        ).json(),
      );
    const agent = await deliveries({
      client: service,
      service: site.service,
      owner: { accountId: user.id, name: user.name, email: user.email, sessionToken },
      workspace,
    });
    const files = [
      await agent.upload("wide.png", "image/png", largePicture(WIDE.width, WIDE.height)),
      await agent.upload("tall.png", "image/png", largePicture(TALL.width, TALL.height)),
    ];
    await agent.create("retry", "Retry webhook deliveries with backoff");
    await agent.deliver("retry");
    await agent.create("pay", TITLE, ITEMS, null, ABOUT);
    await agent.deliver("pay", { files });

    await client.webviewOpenTab({
      tabId: "task",
      route: `/?workspaces=${workspace.id}&task=PAY-2`,
      title: "PAY-2",
    });
    const read = (expression: string) => client.webviewEval(expression);
    const verdicts = () => read(`${ROWS}.map((row) => row.dataset.verdict ?? "")`);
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
    const press = async ([text, keyCode]: readonly [string, number], command = false) => {
      const { focusedPaneId } = await client.layoutSnapshot();
      await client.call("test.window.keyDown", {
        windowPaneId: focusedPaneId,
        expectedPaneId: "webview",
        text,
        keyCode,
        command,
      });
    };
    const compose = (text: string, composing: boolean) =>
      client.call("test.window.composeInWebPage", { text, composing });
    const shot = (name: string) =>
      client.windowScreenshot({ path: test.info().outputPath(`${name}.png`) });
    const cardSays = () => read(`${CARD}?.innerText.replaceAll("\\n", " ") ?? ""`);
    const ready = () =>
      expect
        .poll(() => read(`${CARD}?.querySelectorAll("button[aria-disabled]").length ?? -1`))
        .toBe(0);

    // Until the Web page is mounted, reading it is an error.
    await expect(async () => {
      expect(await verdicts()).toEqual(["met", "met", "not_verified"]);
    }).toPass({ timeout: 30_000 });
    await expect.poll(cardSays).toContain("1 not verified");

    await test.step("the page scrolls as one and keeps its facts in sight", async () => {
      const factsTop = `document.querySelector('[aria-label="Task"] .sticky').getBoundingClientRect().top`;
      const sizes = z
        .object({ height: z.number(), view: z.number(), card: z.number() })
        .parse(
          await read(
            `({ height: ${SCROLLER}.scrollHeight, view: ${SCROLLER}.clientHeight, card: ${CARD}.offsetHeight })`,
          ),
        );
      expect(sizes.card).toBe(56);
      expect(sizes.height).toBeGreaterThan(sizes.view);
      const before = await read(factsTop);
      await shot("top");
      await read(`${SCROLLER}.scrollTo(0, ${SCROLLER}.scrollHeight)`);
      await expect.poll(() => read(factsTop)).toBe(before);
      await expect
        .poll(() =>
          read(
            `document.querySelector("header")?.ownerDocument.body.innerText.split(${JSON.stringify(TITLE)}).length`,
          ),
        )
        .toBe(3);
      await shot("end");
      await read(`${SCROLLER}.scrollTo(0, 0)`);
    });

    await test.step("the title is edited in place with an input method", async () => {
      const height = `document.querySelector('[data-slot="task-description-editor"]').getBoundingClientRect().top`;
      const before = await read(height);
      await click(`document.querySelector('[data-slot="task-title-button"]')`);
      await expect
        .poll(() => read(`document.activeElement?.getAttribute("aria-label")`))
        .toBe("Task title");
      expect(await read(height)).toBe(before);
      await shot("title");
      await press(KEYS.escape);
    });

    await test.step("an input method writes in a row, and the verdicts come back", async () => {
      await click(`${ROWS}[1].querySelector("p")`);
      await read(`(() => {
        const text = ${ROWS}[1].querySelector("p").firstChild;
        getSelection().collapse(text, text.length);
      })()`);
      await compose("ye", true);
      await expect.poll(verdicts).toEqual(["", "", ""]);
      await compose("\u4e5f", false);
      await expect
        .poll(() => read(`${ROWS}[1].querySelector("p").textContent`))
        .toBe(`${ITEMS[1]}\u4e5f`);
      await press(KEYS.back);
      await expect.poll(verdicts).toEqual(["met", "met", "not_verified"]);
      await expect
        .poll(async () => (await agent.task("pay")).descriptionMarkdown, { timeout: 15_000 })
        .toBe(`${ABOUT}\n\n${ITEMS.map((item) => `- [ ] ${item}`).join("\n")}`);
    });

    await test.step("the card never covers the line that is written", async () => {
      const comment = `document.querySelector('[role="textbox"][aria-label="Add a comment"]')`;
      await click(comment);
      for (let line = 1; line <= 6; line += 1) {
        await compose("\u4e00\u884c", false);
        await press(KEYS.enter);
        // The window hands the keys on later, and the next press would be between them.
        await expect.poll(() => read(`${comment}.children.length`)).toBe(line + 1);
      }
      await expect
        .poll(() =>
          read(
            `${comment}.lastElementChild.getBoundingClientRect().bottom <= ${CARD}.getBoundingClientRect().top`,
          ),
        )
        .toBe(true);
    });

    await test.step("the viewer goes to the next picture and gives the focus back", async () => {
      const named = `document.querySelector('[role="dialog"] h2')?.textContent ?? ""`;
      const tile = `document.querySelector('[aria-label="Open wide.png"]')`;
      await click(tile);
      await expect.poll(() => read(named)).toBe("wide.png");
      await expect
        .poll(() => read(`getComputedStyle(document.querySelector('[role="dialog"]')).opacity`))
        .toBe("1");
      await expectPictureFits(() => read(PICTURE_IN_VIEWER), WIDE);
      await shot("viewer-wide");
      // The automation of the app sends no arrow keys. The browser spec presses them.
      await click(`document.querySelector('[aria-label="Next file"]')`);
      await expect.poll(() => read(named)).toBe("tall.png");
      await expectPictureFits(() => read(PICTURE_IN_VIEWER), TALL);
      await shot("viewer-tall");
      await press(KEYS.escape);
      await expect.poll(() => read(named)).toBe("");
      await expect.poll(() => read(`document.activeElement === ${tile}`)).toBe(true);
    });

    await test.step("the field for changes grows, and Accept leads to the next result", async () => {
      await ready();
      await click(`${CARD}.querySelectorAll("button")[0]`);
      await expect.poll(() => read(`document.activeElement?.tagName`)).toBe("TEXTAREA");
      await compose("\u4fdd\u7559\u6309\u94ae\u4e0a\u7684\u5b57", false);
      const low = z.number().parse(await read(`${CARD}.offsetHeight`));
      for (let line = 0; line < 4; line += 1) await press(KEYS.enter);
      await expect.poll(() => read(`${CARD}.offsetHeight`)).toBe(low + 4 * 20);
      await shot("writing");
      await press(KEYS.escape);
      await expect.poll(cardSays).toContain("r1 waits for your review");
      await ready();
      await press(KEYS.enter, true);
      await press(KEYS.enter, true);
      await expect.poll(cardSays).toContain("Next in review: PAY-1 Retry webhook");
      await shot("accepted");
      await ready();
      await press(KEYS.enter, true);
      await press(KEYS.enter, true);
      await expect
        .poll(() => read(`document.querySelector('[data-slot="task-title-button"]')?.textContent`))
        .toContain("Retry webhook");
      await expect.poll(cardSays).toContain("r1 waits for your review");
      expect((await agent.task("pay")).delivery?.state).toBe("accepted");
      expect((await agent.task("retry")).delivery?.state).toBe("open");
    });
  } finally {
    await cleanUp(...stops);
  }
});
