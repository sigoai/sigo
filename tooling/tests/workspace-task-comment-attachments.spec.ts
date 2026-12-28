import { readFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import {
  projectMod,
  startProjectAcceptance,
  type ProjectAcceptance,
} from "./project-acceptance-fixture.ts";
import { workspacePageRow } from "./web-shell-page.ts";

// Images and files in comments (TaskActivity `attachments` and `writing`, decision 0215, ADR-0112). Who may upload, the
// size, how a file is served, and the sweep are tested at the Service, in apps/server/test.

const TITLE = "Fix Safari pay click";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const activity = (page: Page) => page.getByRole("region", { name: "Activity", exact: true });
const field = (page: Page, name = "Add a comment") =>
  activity(page).getByRole("textbox", { name, exact: true });
const button = (page: Page, name: string | RegExp) =>
  activity(page).getByRole("button", { name, exact: true });
const comments = (page: Page) => activity(page).getByRole("article");
const attached = (page: Page) =>
  activity(page).getByRole("list", { name: "Attached files" }).getByRole("listitem");
const problem = (page: Page) => activity(page).getByRole("alert");

async function withTask(
  browser: Parameters<typeof startProjectAcceptance>[0],
  run: (fixture: ProjectAcceptance) => Promise<void>,
) {
  const fixture = await startProjectAcceptance(browser);
  try {
    await fixture.client.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_TASK_MUTATION,
      payload: { id: "pay-click", title: TITLE },
    });
    await run(fixture);
  } finally {
    await fixture.dispose();
  }
}

async function openTask(page: Page) {
  await workspacePageRow(page, "Tasks").click();
  await page.getByRole("link", { name: TITLE }).click();
  await expect(field(page)).toBeVisible();
}

async function pick(page: Page, name: string, mimeType: string, buffer: Buffer) {
  await field(page).click();
  const chooser = page.waitForEvent("filechooser");
  await button(page, "Attach a file").click();
  await (await chooser).setFiles({ name, mimeType, buffer });
}

/** Gives files to the field as a paste or a drop does. */
async function give(
  page: Page,
  kind: "paste" | "drop",
  files: readonly { readonly name: string; readonly type: string; readonly base64: string }[],
  text = "",
) {
  await field(page).evaluate(
    (target, input) => {
      const data = new DataTransfer();
      for (const { name, type, base64 } of input.files) {
        const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
        data.items.add(new File([bytes], name, { type }));
      }
      if (input.text) data.setData("text/plain", input.text);
      const options = { bubbles: true, cancelable: true };
      target.dispatchEvent(
        input.kind === "paste"
          ? new ClipboardEvent("paste", { ...options, clipboardData: data })
          : new DragEvent("drop", { ...options, dataTransfer: data }),
      );
    },
    { kind, files, text },
  );
}

const post = (page: Page) => page.keyboard.press(`${projectMod}+Enter`);

test("a Guest pastes an image and drops a file, and everybody sees and saves them", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  await withTask(browser, async (fixture) => {
    const guest = await fixture.openGuest();
    await openTask(guest);
    await field(guest).click();
    await guest.keyboard.type("This is what a customer sees.");
    await give(guest, "paste", [
      { name: "ipad.png", type: "image/png", base64: PNG.toString("base64") },
    ]);
    await expect(attached(guest)).toHaveText(["ipad.png"]);
    const page = "<script>document.title = 'run'</script>";
    await give(guest, "drop", [
      { name: "report.html", type: "text/html", base64: Buffer.from(page).toString("base64") },
    ]);
    await expect(attached(guest)).toHaveText(["ipad.png", `report.html${String(page.length)} B`]);
    await expect(field(guest)).toHaveText("This is what a customer sees.");
    await post(guest);
    await expect(attached(guest)).toHaveCount(0);

    const leen = await fixture.openOwner();
    await openTask(leen);
    const said = comments(leen).first();
    await expect(said.locator(".sigo-rich-text")).toHaveText("This is what a customer sees.");

    // The image is in the page, in a place that does not change its size, and opens large.
    const image = said.getByRole("button", { name: "Open ipad.png", exact: true });
    await expect(image).toBeEnabled();
    expect(await image.boundingBox()).toMatchObject({ width: 260, height: 132 });
    await image.click();
    const dialog = leen.getByRole("dialog", { name: "ipad.png" });
    await expect
      .poll(() =>
        dialog.getByRole("img").evaluate((shown) => (shown as HTMLImageElement).naturalWidth),
      )
      .toBe(1);
    await leen.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // Everything else is saved and never opened.
    const title = await leen.title();
    const download = leen.waitForEvent("download");
    await said.getByRole("button", { name: /^Download report\.html/ }).click();
    const saved = await download;
    expect(saved.suggestedFilename()).toBe("report.html");
    expect(readFileSync(await saved.path(), "utf8")).toBe(page);
    expect(await leen.title()).toBe(title);
    expect(leen.context().pages()).toHaveLength(1);
  });
});

test("a comment waits for its files, says why, and goes without the ones that are removed", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  await withTask(browser, async (fixture) => {
    const page = await fixture.openOwner();
    await openTask(page);
    const held: (() => Promise<void>)[] = [];
    let fails = false;
    await page.route("**/v1/workspaces/*/attachments", async (route) => {
      if (fails) return route.abort();
      await new Promise<void>((resolve) => {
        held.push(async () => {
          await route.continue();
          resolve();
        });
      });
    });

    await field(page).click();
    await page.keyboard.type("The trace");
    await pick(page, "trace.zip", "application/zip", Buffer.from("trace"));
    await expect(attached(page)).toHaveText([/^trace\.zipUploading \d+%$/]);
    await post(page);
    await expect(problem(page)).toHaveText("Wait until trace.zip is uploaded, or remove it.");
    await expect(comments(page)).toHaveCount(0);
    await expect(field(page)).toHaveText("The trace");

    // An upload goes on while its Task is not on the screen, and its file waits in the draft.
    await page.goBack();
    await expect(page.getByRole("link", { name: TITLE })).toBeVisible();
    await expect.poll(() => held.length).toBe(1);
    await held[0]?.();
    await expect
      .poll(() => page.evaluate(() => JSON.stringify(localStorage)))
      .toContain("trace.zip");
    await page.reload();
    await openTask(page);
    await expect(attached(page)).toHaveText(["trace.zip5 B"]);
    await expect(field(page)).toHaveText("The trace");

    // One that fails can be tried again or removed. The text is never touched.
    fails = true;
    await pick(page, "video.mov", "video/quicktime", Buffer.from("video"));
    await expect(attached(page).last()).toContainText("Not uploaded");
    await field(page).click();
    await post(page);
    await expect(problem(page)).toHaveText("video.mov was not uploaded. Try again or remove it.");
    await button(page, "Try again to upload video.mov").click();
    await expect(attached(page).last()).toContainText("Not uploaded");
    await button(page, "Remove video.mov").click();
    await expect(problem(page)).toHaveCount(0);
    await expect(attached(page)).toHaveText(["trace.zip5 B"]);
    await expect(field(page)).toBeFocused();
    await post(page);
    await expect(comments(page)).toHaveCount(1);
    await expect(button(page, "Download trace.zip 5 B")).toBeVisible();
  });
});

test("says what cannot be attached before anything is sent, and posts the text offline", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  await withTask(browser, async (fixture) => {
    const page = await fixture.openOwner();
    await openTask(page);
    let sent = 0;
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/attachments")) sent += 1;
    });
    await field(page).click();
    await page.keyboard.type("Too much");
    await field(page).evaluate((target) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(25 * 1024 * 1024 + 1)], "movie.mov"));
      data.items.add(new File([], "nothing.txt"));
      target.dispatchEvent(
        new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }),
      );
    });
    await expect(problem(page)).toHaveText(
      "movie.mov is too large. A file can have up to 25 MB. nothing.txt is empty.",
    );
    await expect(attached(page)).toHaveCount(0);

    // A picture of copied text is not what was meant.
    const png = { name: "image.png", type: "image/png", base64: PNG.toString("base64") };
    await give(page, "paste", [png], " of it");
    await expect(field(page)).toHaveText("Too much of it");
    await expect(attached(page)).toHaveCount(0);
    expect(sent).toBe(0);

    await page.context().setOffline(true);
    await expect(page.locator('[data-slot="workspace-offline-status"]')).toBeVisible();
    await give(page, "paste", [png]);
    await expect(problem(page)).toHaveText(
      "Files can only be attached while you are online. You can post the text without them.",
    );
    await post(page);
    await expect(comments(page)).toHaveCount(1);
    await expect(comments(page).locator("time")).toHaveText("Sends when you are online");
    expect(sent).toBe(0);
  });
});

test("an edit keeps, removes and adds files", async ({ browser }) => {
  test.setTimeout(120_000);
  await withTask(browser, async (fixture) => {
    const page = await fixture.openOwner();
    await openTask(page);
    await pick(page, "old.zip", "application/zip", Buffer.from("old"));
    await expect(attached(page)).toHaveText(["old.zip3 B"]);
    // A file is enough to say something.
    await button(page, /^Comment/).click();
    await expect(comments(page)).toHaveCount(1);

    await comments(page).first().hover();
    await comments(page)
      .first()
      .getByRole("button", { name: /^More actions/ })
      .click();
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const edit = field(page, "Edit comment");
    await expect(edit).toBeFocused();
    await expect(edit).toHaveText("");
    const editing = comments(page).first();
    await editing
      .locator('input[type="file"]')
      .setInputFiles({ name: "new.zip", mimeType: "", buffer: Buffer.from("newer") });
    await expect(attached(page)).toHaveText(["old.zip3 B", "new.zip5 B"]);
    await button(page, "Remove old.zip").click();
    await expect(edit).toBeFocused();
    await page.keyboard.type("Use this one");
    await post(page);
    await expect(edit).toHaveCount(0);
    await expect(editing.locator(".sigo-rich-text")).toHaveText("Use this one");
    await expect(editing.locator('[data-slot="comment-file"]')).toHaveText([/new\.zip/]);
  });
});
