import { mkdtempSync, rmSync } from "node:fs";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { POST_COMMENT_MUTATION } from "../../contexts/comments/src/contract.ts";
import {
  CREATE_DOCUMENT_MUTATION,
  createDocumentId,
  documentShortIdFromId,
} from "../../contexts/documents/src/contract.ts";
import { cleanUp } from "./core-fixture.ts";
import {
  skipWithoutDesktop,
  startDesktopWorkspace,
  type Stops,
} from "./desktop-native-workspace-fixture.ts";

test("opens a Document comment link and replies with the native input method @desktop-native", async () => {
  skipWithoutDesktop();
  const root = mkdtempSync("/tmp/sigo-document-comments-");
  const stops: Stops = [() => rmSync(root, { recursive: true, force: true })];
  try {
    const { desktop, workspace, mutate } = await startDesktopWorkspace(root, stops);
    const { client } = desktop;
    const id = createDocumentId(Date.now());
    await mutate(CREATE_DOCUMENT_MUTATION, { id, title: "Checkout" });
    await mutate(POST_COMMENT_MUTATION, {
      id: "first",
      subject: { kind: "document", id },
      body: "Check the trace",
      anchor: {
        start: "AAEA",
        end: "AAEB",
        blockId: "p",
        generation: 1,
        quote: "Hello",
        state: "anchored",
      },
    });
    await client.webviewOpenTab({
      tabId: "document",
      route: `/?workspaces=${workspace.id}&document=checkout-${documentShortIdFromId(id)}&documentComment=first`,
      title: "Checkout",
    });
    const replies = () =>
      client.webviewEval(
        `[...document.querySelectorAll('[aria-label="Comments"] .sigo-rich-text')].map(item => item.textContent)`,
      );
    await expect(async () => {
      expect(await replies()).toEqual(["Check the trace"]);
    }).toPass({ timeout: 30_000 });

    const editor = `document.querySelector('[role="textbox"][aria-label="Reply"]')`;
    const place = z.object({ x: z.number(), y: z.number() }).parse(
      await client.webviewEval(`(() => {
        const { left, top, height } = ${editor}.getBoundingClientRect();
        return { x: left + 20, y: top + height / 2 };
      })()`),
    );
    await client.call("test.window.clickWebPage", place);
    await expect.poll(() => client.webviewEval(`document.activeElement === ${editor}`)).toBe(true);
    await client.call("test.window.composeInWebPage", { text: "cha", composing: true });
    await expect.poll(() => client.webviewEval(`${editor}.textContent`)).toBe("cha");
    expect(await replies()).toEqual(["Check the trace"]);
    await client.call("test.window.composeInWebPage", { text: "查过了", composing: false });
    await expect.poll(() => client.webviewEval(`${editor}.textContent`)).toBe("查过了");
    const { focusedPaneId } = await client.layoutSnapshot();
    await client.call("test.window.keyDown", {
      windowPaneId: focusedPaneId,
      expectedPaneId: "webview",
      text: "\r",
      keyCode: 36,
      command: true,
    });
    await expect.poll(replies).toEqual(["Check the trace", "查过了"]);
  } finally {
    await cleanUp(...stops);
  }
});
