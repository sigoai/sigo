import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

import { putBotAttachment, sendBotMessage } from "../../contexts/bots/src/client.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { solidPng } from "./clipboard-image-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { connectProtoLocalDaemon } from "./proto-backend/index.ts";

test.setTimeout(120_000);
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

interface Iris {
  readonly environment: BrowserBotEnvironment;
  readonly bot: { readonly id: string };
  readonly state: string;
}

/** The page of a new Bot on a linked computer with a core of its own. */
async function withIris(browser: Browser, page: Page, run: (iris: Iris) => Promise<void>) {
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
    await run({ environment, bot, state: join(root, "state") });
  } finally {
    await environment?.dispose();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
}

const shoot = (page: Page, state: string) =>
  recordDesignShot(page, {
    board: "DeskBotChat",
    state: { platform: "desktop", panel: "closed", state },
    theme: "light",
  });

/** Pastes or drops files as the browser does: the clipboard and the drag of the machine stay as they are. */
async function hand(
  target: Locator,
  how: "paste" | "dragover" | "drop",
  files: readonly { readonly name: string; readonly type: string; readonly data: Buffer }[],
) {
  await target.evaluate(
    (element, { how, files }) => {
      const held = new DataTransfer();
      for (const { name, type, base64 } of files) {
        const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
        held.items.add(new File([bytes], name, { type }));
      }
      const options = { bubbles: true, cancelable: true };
      element.dispatchEvent(
        how === "paste"
          ? new ClipboardEvent(how, { ...options, clipboardData: held })
          : new DragEvent(how, { ...options, dataTransfer: held }),
      );
    },
    {
      how,
      files: files.map(({ name, type, data }) => ({ name, type, base64: data.toString("base64") })),
    },
  );
}

/** The files that the computer keeps for the Attachments of a Bot. */
function kept(state: string, botId: string): readonly string[] {
  const directory = join(state, "bots", botId, "attachments");
  return existsSync(directory) ? readdirSync(directory) : [];
}

test("a picture that came with a message shows in the conversation, opens in full and is saved", async ({
  browser,
  page,
}) => {
  await withIris(browser, page, async ({ bot, state }) => {
    // The message comes from another client of the computer.
    const original = solidPng(1440, 900, [200, 40, 40]);
    const daemon = await connectProtoLocalDaemon(state);
    try {
      const place = { botId: bot.id, conversationId: bot.id };
      const say = async (
        text: string,
        pictures: readonly (readonly [name: string, data: Uint8Array])[],
      ) => {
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
      await say("Can you look?", [["safari-pay.png", original]]);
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
      await shoot(page, "picture");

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
      expect(readFileSync(await saved.path()).equals(original)).toBe(true);
      await page.keyboard.press("Escape");
      await expect(viewer).toBeHidden();
      await expect(thumbnail).toBeFocused();

      await say("And these.", [
        ["a.png", solidPng(300, 900, [40, 200, 40])],
        ["b.png", solidPng(900, 300, [40, 40, 200])],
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
    } finally {
      daemon.close();
    }
  });
});

test("a file that came with a message is a row, and a press saves the bytes that the computer stored", async ({
  browser,
  page,
}) => {
  await withIris(browser, page, async ({ bot, state }) => {
    const daemon = await connectProtoLocalDaemon(state);
    try {
      const place = { botId: bot.id, conversationId: bot.id };
      // A page that would run if anything opened it, a log, and a picture that is broken.
      const files = [
        ["report.html", Buffer.from("<script>document.title = 'opened'</script>")],
        ["app.log", Buffer.from(Array.from({ length: 2000 }, (_, n) => `entry ${n}\n`).join(""))],
        ["shot.png", solidPng(400, 300, [200, 40, 40]).subarray(0, 60)],
      ] as const;
      const attachmentIds: string[] = [];
      for (const [name, data] of files) {
        const put = await putBotAttachment(daemon.rpc, {
          ...place,
          operationId: `put_${name}`,
          name,
          data,
        });
        expect(put.kind).toEqual({ type: "file" });
        attachmentIds.push(put.id);
      }
      await sendBotMessage(daemon.rpc, {
        ...place,
        text: "Read these",
        operationId: "say_files",
        attachmentIds,
      });
      const rows = page.locator('[data-slot="message-file"]');
      await expect(rows).toHaveCount(files.length);
      // Only the bytes as they came: nothing smaller is made of a file.
      expect([...kept(state, bot.id)].sort()).toEqual([...attachmentIds].sort());
      for (const [name, data] of files) {
        const saving = page.waitForEvent("download");
        await page.getByRole("button", { name: `Save ${name}` }).click();
        const saved = await saving;
        expect(saved.suggestedFilename()).toBe(name);
        expect(readFileSync(await saved.path()).equals(data)).toBe(true);
      }
      expect(await page.title()).not.toBe("opened");
      await expect(page.getByRole("img", { name: "shot.png" })).toHaveCount(0);

      // A log can hold a secret, so it goes as a picture does.
      await rows.filter({ hasText: "app.log" }).hover();
      await page.getByRole("button", { name: "Remove app.log" }).click();
      const question = page.getByRole("alertdialog", { name: "Remove this file?" });
      await question.getByRole("button", { name: "Remove" }).click();
      await expect(page.getByRole("button", { name: "app.log. Removed by you" })).toBeDisabled();
      expect(kept(state, bot.id)).not.toContain(attachmentIds[1]);
    } finally {
      daemon.close();
    }
  });
});

test("pictures are pasted, dropped and picked in the message field, and go when Send is pressed", async ({
  browser,
  page,
}) => {
  await withIris(browser, page, async ({ environment, bot, state }) => {
    const field = page.getByRole("textbox", { name: "Message Iris" });
    const send = page.getByRole("button", { name: "Send", exact: true });
    const tray = page.locator('[data-slot="bot-attachment-tray"]');
    const uploading = tray.getByText(/^Uploading/);
    const image = (name: string, color: readonly [number, number, number]) => ({
      name,
      type: "image/png",
      data: solidPng(1440, 900, color),
    });

    // Without a word.
    await hand(field, "paste", [image("safari-pay.png", [200, 40, 40])]);
    await expect(tray.getByRole("img", { name: "safari-pay.png" })).toBeVisible();
    await send.click();
    await expect(page.getByRole("button", { name: "Open safari-pay.png" })).toBeVisible();
    await expect(tray).toBeHidden();

    // Dropped on the text, far from the field; the second one is taken out again.
    const conversation = page.locator('[data-slot="attachment-drop-area"]');
    const dropped = [image("a.png", [40, 200, 40]), image("b.png", [40, 40, 200])];
    await hand(conversation, "dragover", dropped);
    const notice = page.getByText("Drop to add to your message");
    await expect(notice).toBeVisible();
    await shoot(page, "drop");
    await hand(notice, "drop", dropped);
    await expect(notice).toBeHidden();
    await expect(tray.getByRole("group", { name: "2 attachments" })).toBeVisible();
    await expect(uploading).toBeHidden();
    await shoot(page, "attached");
    // Three files for each: the original, and what the text and the model get.
    await expect.poll(() => kept(state, bot.id).length).toBe(9);
    await tray.getByRole("button", { name: "Remove b.png" }).click();
    await expect.poll(() => kept(state, bot.id).length).toBe(6);

    // The computer goes away: words and pictures stay, also one that is added now.
    await environment.linked.hostDaemon.stop();
    await expect(
      page.getByText(/is offline\. Images and files can be sent when it is back\.$/),
    ).toBeVisible({
      timeout: 60_000,
    });
    await field.fill("Look at both");
    await page.getByRole("button", { name: "Message actions" }).click();
    await shoot(page, "plus");
    const choosing = page.waitForEvent("filechooser");
    await page.getByRole("menuitem", { name: "Add image\u2026" }).click();
    const chooser = await choosing;
    expect(chooser.isMultiple()).toBe(true);
    const { name, type, data } = image("c.png", [200, 200, 40]);
    await chooser.setFiles({ name, mimeType: type, buffer: data });
    await expect(tray.getByRole("group", { name: "2 attachments" })).toBeVisible();
    await expect(uploading).toBeHidden();
    await expect(send).toBeDisabled();

    await environment.linked.restartHostDaemon();
    await expect(send).toBeEnabled({ timeout: 60_000 });
    await expect(field).toHaveValue("Look at both");
    await send.click();
    const pictures = page.getByRole("group", { name: "2 pictures" });
    await expect(pictures.getByRole("button", { name: "Open a.png" })).toBeVisible();
    await expect(pictures.getByRole("button", { name: "Open c.png" })).toBeVisible();
    await expect(page.locator('[data-slot="bot-user-message"]')).toContainText("Look at both");
    await expect(field).toHaveValue("");
    await expect(tray).toBeHidden();
  });
});

test("files are pasted, dropped and picked in the message field, and the Bot reads the one that was sent", async ({
  browser,
  page,
}) => {
  await withIris(browser, page, async ({ bot, state }) => {
    const field = page.getByRole("textbox", { name: "Message Iris" });
    const send = page.getByRole("button", { name: "Send", exact: true });
    const tray = page.locator('[data-slot="bot-attachment-tray"]');
    const uploading = tray.getByText(/^Uploading/);
    const file = (name: string, type: string, data: Buffer) => ({ name, type, data });
    const log = Buffer.from("GET /pay 200\nGET /pay 502 upstream closed\n");

    // Pasted, and named like a picture: only the computer knows better.
    await hand(field, "paste", [file("shot.png", "image/png", Buffer.from("not a picture"))]);
    await expect(tray.getByText("13 B")).toBeVisible();
    await expect(tray.getByRole("img")).toHaveCount(0);

    const notice = page.getByText("Drop to add to your message");
    const dropped = [file("trace.zip", "application/zip", Buffer.from("PK\u0003\u0004"))];
    await hand(page.locator('[data-slot="attachment-drop-area"]'), "dragover", dropped);
    await expect(page.getByText("Up to 10 images and files, 20 MB each")).toBeVisible();
    await hand(notice, "drop", dropped);

    const pick = async (name: string, buffer: Buffer) => {
      await page.getByRole("button", { name: "Message actions" }).click();
      const choosing = page.waitForEvent("filechooser");
      await page.getByRole("menuitem", { name: "Add file\u2026" }).click();
      await (await choosing).setFiles({ name, mimeType: "", buffer });
    };
    await pick("video.mov", Buffer.alloc(20 * 1024 * 1024 + 1));
    await expect(tray.getByText("This is over 20 MB. Choose a smaller one.")).toBeVisible();
    await tray.getByRole("button", { name: "Remove video.mov" }).click();
    await pick("app.log", log);
    await expect(tray.getByRole("group", { name: "3 attachments" })).toBeVisible();
    await expect(uploading).toBeHidden();
    await shoot(page, "uploading");
    // One file on the disk for each: nothing smaller is made of a file.
    await expect.poll(() => kept(state, bot.id).length).toBe(3);

    await field.fill("Read the file");
    await send.click();
    await expect(tray).toBeHidden();
    const rows = page.locator('[data-slot="message-file"]');
    await expect(rows).toHaveCount(3);
    await expect(page.getByRole("button", { name: "Save shot.png" })).toBeVisible();
    const saving = page.waitForEvent("download");
    await page.getByRole("button", { name: "Save app.log" }).click();
    expect(readFileSync(await (await saving).path()).equals(log)).toBe(true);
    // The Bot called its tool with the ID that it was given.
    await expect(page.getByText("GET /pay 502 upstream closed")).toBeVisible({ timeout: 60_000 });
  });
});

test("a picture that the owner removes leaves its place with the reason on every device", async ({
  browser,
  page,
}) => {
  await withIris(browser, page, async ({ environment, bot, state }) => {
    const field = page.getByRole("textbox", { name: "Message Iris" });
    await hand(field, "paste", [
      { name: "safari-pay.png", type: "image/png", data: solidPng(1440, 900, [200, 40, 40]) },
      { name: "safari-console.png", type: "image/png", data: solidPng(900, 600, [40, 40, 200]) },
    ]);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const other = await page.context().newPage();
    await other.goto(environment.botHref(bot.id), { waitUntil: "domcontentloaded" });
    const open = (on: Page) => on.getByRole("button", { name: "Open safari-pay.png" });
    await expect(open(other)).toBeVisible();
    // The original, the preview and the form for a model, of each.
    expect(kept(state, bot.id)).toHaveLength(6);

    await open(page).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove\u2026" }).click();
    const question = page.getByRole("alertdialog", { name: "Remove this picture?" });
    await expect(question).toContainText("Your message stays.");
    // This browser can be on another computer.
    await expect(question).not.toContainText("this computer");
    await shoot(page, "pictureRemove");
    await question.getByRole("button", { name: "Cancel" }).click();
    await expect(question).toBeHidden();
    expect(kept(state, bot.id)).toHaveLength(6);

    await page.getByRole("dialog").getByRole("button", { name: "Remove\u2026" }).click();
    await question.getByRole("button", { name: "Remove" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    for (const device of [page, other]) {
      const place = device.getByRole("img", { name: "safari-pay.png. Removed by you" });
      await expect(place).toBeVisible();
      await expect(open(device)).toBeHidden();
      await expect(device.getByRole("button", { name: "Open safari-console.png" })).toBeVisible();
    }
    expect(kept(state, bot.id)).toHaveLength(3);
    await page.reload();
    await expect(page.getByRole("img", { name: "safari-pay.png. Removed by you" })).toBeVisible();
  });
});
