import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { deflateSync, crc32 } from "node:zlib";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { putBotAttachment, sendBotMessage } from "../../contexts/bots/src/client.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { connectProtoLocalDaemon } from "./proto-backend/index.ts";

/** A PNG of one color: every row starts with its filter byte. */
function png(width: number, height: number, color: readonly [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, Buffer.from(color))]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test.setTimeout(120_000);
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

type Pictures = readonly (readonly [string, Buffer])[];

/** A Bot whose conversation is open, on a computer that takes a message with pictures from another client. */
async function withBot(
  { browser, page }: { readonly browser: Browser; readonly page: Page },
  run: (bot: {
    readonly href: string;
    readonly files: () => readonly string[];
    readonly say: (text: string, pictures: Pictures) => Promise<void>;
  }) => Promise<void>,
) {
  const root = mkdtempSync("/tmp/sigo-attachments-e2e-");
  const core = await startCore(join(root, "core"), "attachments-e2e");
  let environment: BrowserBotEnvironment | undefined;
  try {
    environment = await startBrowserBotEnvironment({
      browser,
      root,
      coreSocket: core.socketPath,
      scriptedCodingAgent: true,
    });
    const owner = await environment.owner();
    const created = await owner("/api/bots/create", {
      name: "Iris",
      preset: "blank",
      avatar: { seed: 6, tone: 2 },
    });
    expect(created.status).toBe(200);
    const { bot } = (await created.json()) as { bot: { id: string } };
    const href = environment.botHref(bot.id);
    await environment.signIn(page);
    await page.goto(href, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("textbox", { name: "Message Iris" })).toBeVisible();

    // The composer takes no picture yet (SIGO-1499), so the message comes from another client of the computer.
    const daemon = await connectProtoLocalDaemon(join(root, "state"));
    try {
      const place = { botId: bot.id, conversationId: bot.id };
      const say = async (text: string, pictures: Pictures) => {
        const attachmentIds: string[] = [];
        for (const [name, data] of pictures) {
          const operationId = `put_${name}`;
          const put = await putBotAttachment(daemon.rpc, { ...place, operationId, name, data });
          attachmentIds.push(put.id);
        }
        await sendBotMessage(daemon.rpc, {
          ...place,
          text,
          operationId: `say_${text}`,
          attachmentIds,
        });
      };
      const files = () => readdirSync(join(root, "state", "bots", bot.id, "attachments"));
      await run({ href, files, say });
    } finally {
      daemon.close();
    }
  } finally {
    await environment?.dispose();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
}

const RED = png(1440, 900, [200, 40, 40]);

test("a picture that came with a message shows in the conversation, opens in full and is saved", async ({
  browser,
  page,
}) => {
  await withBot({ browser, page }, async ({ say }) => {
    await say("Can you look?", [["safari-pay.png", RED]]);
    const one = page.getByRole("group", { name: "1 picture" });
    const thumbnail = one.getByRole("button", { name: "Open safari-pay.png" });
    await expect(thumbnail).toBeVisible();
    await expect(page.locator('[data-slot="bot-user-message"]')).toContainText("Can you look?");
    const box = await one.locator('[data-slot="message-picture"]').boundingBox();
    expect([box?.width, box?.height]).toEqual([320, 200]);
    // The preview is what is drawn, not the original.
    await expect
      .poll(() =>
        thumbnail.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth),
      )
      .toBe(512);
    await recordDesignShot(page, { board: "DeskBotChat", state: "picture", theme: "light" });

    await thumbnail.click();
    const viewer = page.getByRole("dialog", { name: "safari-pay.png" });
    const full = viewer.getByRole("img", { name: "safari-pay.png" });
    await expect
      .poll(() => full.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(1440);
    const saving = page.waitForEvent("download");
    await viewer.getByRole("button", { name: "Save" }).click();
    const saved = await saving;
    expect(saved.suggestedFilename()).toBe("safari-pay.png");
    expect(readFileSync(await saved.path()).equals(RED)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
    await expect(thumbnail).toBeFocused();

    await say("And these.", [
      ["a.png", png(300, 900, [40, 200, 40])],
      ["b.png", png(900, 300, [40, 40, 200])],
    ]);
    const several = page.getByRole("group", { name: "2 pictures" });
    await expect(several.getByRole("button")).toHaveCount(2);
    const sizes = await several
      .locator('[data-slot="message-picture"]')
      .evaluateAll((tiles) => tiles.map((tile) => [tile.clientWidth, tile.clientHeight]));
    expect(sizes).toEqual([
      [132, 132],
      [132, 132],
    ]);
  });
});

test("a picture that the owner removes leaves its place with the reason on every device", async ({
  browser,
  page,
}) => {
  await withBot({ browser, page }, async ({ href, files, say }) => {
    await say("Can you look?", [
      ["safari-pay.png", RED],
      ["safari-console.png", png(900, 600, [40, 40, 200])],
    ]);
    const other = await page.context().newPage();
    await other.goto(href, { waitUntil: "domcontentloaded" });
    const open = (on: Page) => on.getByRole("button", { name: "Open safari-pay.png" });
    await expect(open(other)).toBeVisible();
    expect(files()).toHaveLength(6);

    await open(page).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove\u2026" }).click();
    const question = page.getByRole("alertdialog", { name: "Remove this picture?" });
    await expect(question).toContainText("Your message stays.");
    // This browser can be on another computer.
    await expect(question).not.toContainText("this computer");
    await recordDesignShot(page, { board: "DeskBotChat", state: "pictureRemove", theme: "light" });
    await question.getByRole("button", { name: "Cancel" }).click();
    await expect(question).toBeHidden();
    expect(files()).toHaveLength(6);

    await page.getByRole("dialog").getByRole("button", { name: "Remove\u2026" }).click();
    await question.getByRole("button", { name: "Remove" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    for (const device of [page, other]) {
      const place = device.getByRole("img", { name: "safari-pay.png. Removed by you" });
      await expect(place).toBeVisible();
      await expect(open(device)).toBeHidden();
      await expect(device.getByRole("button", { name: "Open safari-console.png" })).toBeVisible();
    }
    // The original, the preview and the form for a model.
    expect(files()).toHaveLength(3);
    await page.reload();
    await expect(page.getByRole("img", { name: "safari-pay.png. Removed by you" })).toBeVisible();
  });
});
