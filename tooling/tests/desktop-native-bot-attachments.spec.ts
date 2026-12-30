import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createBot } from "../../contexts/bots/src/client.ts";
import { detectCliAgents } from "../../contexts/model-access/src/client.ts";
import { solidPng } from "./clipboard-image-fixture.ts";
import { cleanUp } from "./core-fixture.ts";
import { withLocalDaemon } from "./desktop-daemon-client.ts";
import { startDesktopWorkspace, type Stops } from "./desktop-native-workspace-fixture.ts";
import { installScriptedCodingAgent } from "./fake-coding-agent.ts";

// Images and files in a Bot conversation in the Desktop window (ADR-0124): the message field and the text are the Web page, but
// pasting, dropping, drawing the bytes and saving go through WebKit and the window.

test.describe("native Desktop Bot attachments @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Requires Apple Silicon macOS.",
  );
  test.skip(!process.env.SIGO_TEST_HC, "Requires SIGO_TEST_HC.");

  const stops: Stops = [];
  test.afterEach(() => cleanUp(...stops.splice(0)));

  test("pictures and files are pasted and dropped, sent, read by the Bot and saved", async () => {
    test.setTimeout(240_000);
    const root = mkdtempSync("/tmp/sigo-bot-attachments-");
    stops.push(() => rmSync(root, { recursive: true, force: true }));
    installScriptedCodingAgent(root);
    const { desktop, downloads } = await startDesktopWorkspace(root, stops);
    const { client } = desktop;
    const { bot } = await withLocalDaemon(join(root, "state"), async ({ rpc }) => {
      await detectCliAgents(rpc);
      return createBot(rpc, { name: "Iris", preset: "blank", avatar: { seed: 5, tone: 5 } });
    });
    const page = (script: string) =>
      client.webviewEval(`(() => {
        const page = document.querySelector('[data-active="true"] [data-slot="bot-page"]');
        const named = (name) => document.querySelector('[aria-label="' + name + '"]');
        ${script}
      })()`);
    const shows = (script: string) => expect.poll(() => page(script), { timeout: 25_000 });
    const picture = (name: string) =>
      client.windowScreenshot({ path: test.info().outputPath(`${name}.png`) });

    await client.windowSetSize({ width: 1440, height: 900 });
    await expect
      .poll(
        () => client.call("test.window.clickElement", { testId: `sidebar-row-bot:${bot.id}` }),
        { timeout: 25_000 },
      )
      .toEqual({ clicked: true });
    await expect
      .poll(async () => (await client.webviewState()).rightPanel.kind, { timeout: 25_000 })
      .toBe("botHomeClosed");
    await shows(`return page?.querySelector("textarea") !== null && page !== null;`).toBe(true);

    const original = solidPng(1440, 900);
    const hand = (
      how: "paste" | "drop",
      names: readonly string[],
      { data, type } = { data: original, type: "image/png" },
    ) =>
      page(`
        const bytes = Uint8Array.from(atob("${data.toString("base64")}"), (c) => c.charCodeAt(0));
        const held = new DataTransfer();
        for (const name of ${JSON.stringify(names)})
          held.items.add(new File([bytes], name, { type: "${type}" }));
        const options = { bubbles: true, cancelable: true };
        const area = page.querySelector('[data-slot="attachment-drop-area"]');
        if ("${how}" === "paste")
          page.querySelector("textarea").dispatchEvent(
            new ClipboardEvent("paste", { ...options, clipboardData: held }),
          );
        else
          for (const kind of ["dragover", "drop"])
            area.dispatchEvent(new DragEvent(kind, { ...options, dataTransfer: held }));
        return true;
      `);
    const uploaded = (count: number) =>
      shows(`
        const items = page.querySelectorAll('[data-slot="bot-attachment-tray-item"]');
        const busy = page.querySelector('[data-slot="bot-attachment-tray"] [aria-label^="Uploading"]');
        // Send is off until the page has reached the computer.
        return items.length + (busy || named("Send").disabled ? " waiting" : "");
      `).toBe(String(count));
    const send = () => page(`named("Send").click(); return true;`);

    await hand("paste", ["safari-pay.png"]);
    await uploaded(1);
    await picture("tray");
    await send();
    const drawn = `return [...page.querySelectorAll('[data-slot="message-picture"] img')]
      .map((image) => image.naturalWidth).join();`;
    // The preview of the picture, through the socket of the computer.
    await shows(drawn).toBe("512");

    await hand("drop", ["a.png", "b.png"]);
    await uploaded(2);
    await send();
    await shows(drawn).toBe("512,512,512");
    await picture("timeline");

    await page(`named("Open safari-pay.png").click(); return true;`);
    const viewer = `document.querySelector('[data-slot="picture-viewer"]')`;
    await shows(`return ${viewer}?.querySelector("img")?.naturalWidth;`).toBe(1440);
    await picture("open");
    await page(`
      [...${viewer}.querySelectorAll("button")].find((each) => each.textContent === "Save").click();
      return true;
    `);
    await expect
      .poll(() => readdirSync(downloads), { timeout: 25_000 })
      .toEqual(["safari-pay.png"]);
    expect(readFileSync(join(downloads, "safari-pay.png")).equals(original)).toBe(true);
    await page(`${viewer}.querySelector('[aria-label="Close"]').click(); return true;`);

    const data = Buffer.from("GET /pay 502 upstream closed\n");
    await hand("paste", ["app.log"], { data, type: "text/plain" });
    await uploaded(1);
    await page(`
      const field = page.querySelector("textarea");
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set
        .call(field, "Read the file");
      field.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    `);
    await picture("tray-file");
    await send();
    await shows(`return page.querySelectorAll('[data-slot="message-file"]').length;`).toBe(1);
    // The Bot called its tool, and what it says is what is in the file.
    await shows(`return page.textContent.includes("The file says:") &&
      page.textContent.includes("502 upstream closed");`).toBe(true);
    await picture("timeline-file");
    await page(`page.querySelector('[data-slot="message-file"] button').click(); return true;`);
    await expect
      .poll(() => readdirSync(downloads).sort(), { timeout: 25_000 })
      .toEqual(["app.log", "safari-pay.png"]);
    expect(readFileSync(join(downloads, "app.log")).equals(data)).toBe(true);
  });
});
