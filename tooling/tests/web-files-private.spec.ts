import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { storedText } from "./stored-text.ts";
import {
  changedFiles,
  changesSheet,
  filePeek,
  row,
  showRail,
  useWebFiles,
} from "./web-files-page.ts";
import { signOutFromSidebar } from "./web-shell-page.ts";
import { space, writeSpaces } from "./web-spaces.ts";

// Files stay on the computer: this browser keeps nothing of them, and what they contain cannot act (SIGO-1285).

const files = useWebFiles("web-files-private");
test.describe.configure({ mode: "default" });
test.setTimeout(120_000);

const MARKER = "privateMarker7431";

test("hostile Markdown and SVG run nothing and load nothing", async ({ browser }) => {
  let hits = 0;
  const server = createServer((_request, response) => {
    hits += 1;
    response.end();
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const bait = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const { repoDir } = files.repo();
    writeFileSync(
      join(repoDir, "hostile.md"),
      [
        "# Harmless title",
        `![pixel](${bait}/image.png)`,
        `<img src="${bait}/raw.png" onerror="window.ran = 1">`,
        `<script>window.ran = 1</script><iframe src="${bait}/frame"></iframe>`,
        "[script](javascript:window.ran=1) [data](data:text/html,x) [up](../../../etc/hosts)",
        `[web](${bait}/web)`,
      ].join("\n\n"),
    );
    writeFileSync(
      join(repoDir, "hostile.svg"),
      `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" onload="window.ran = 1"><script>window.ran = 1</script><image href="${bait}/svg.png" width="9" height="9"/><rect width="40" height="40"/></svg>`,
    );
    const program = files.startProgram(repoDir);
    await writeSpaces(files.core().socketPath, [space("work", program.address)]);
    const page = await files.openSpace(browser, "work");
    await showRail(page, "Files");
    await row(page, "hostile.md").click();
    const peek = filePeek(page);
    await expect(peek.getByRole("heading", { name: "Harmless title" })).toBeVisible();
    await expect(peek.getByRole("link")).toHaveCount(1);
    await expect(peek.getByRole("link")).toHaveAttribute("rel", /noopener/);
    await expect(peek.locator("article :is(img, iframe, script)")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await row(page, "hostile.svg").click();
    const image = peek.getByRole("img", { name: "Preview of hostile.svg" });
    await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(40);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => Reflect.get(window, "ran"))).toBeUndefined();
    expect(hits).toBe(0);
  } finally {
    server.close();
  }
});

// Last: it ends the session that the other tests share.
test("no name, content or change of a file is stored, logged or sent as an address", async ({
  browser,
}) => {
  const { repoDir } = files.repo();
  writeFileSync(join(repoDir, `${MARKER}-name.ts`), `export const ${MARKER} = "text";\n`);
  writeFileSync(join(repoDir, ".env"), `KEY=${MARKER}\n`);
  const program = files.startProgram(repoDir);
  await writeSpaces(files.core().socketPath, [space("work", program.address)]);
  const page = await files.openSpace(browser, "work");
  const logged: string[] = [];
  const requested: string[] = [];
  page.on("console", (message) => logged.push(message.text()));
  page.on("request", (request) => requested.push(request.url()));

  await showRail(page, "Files");
  await row(page, `${MARKER}-name.ts`).click();
  await expect(filePeek(page)).toContainText(`export const ${MARKER}`);
  await page.keyboard.press("Escape");
  await row(page, ".env").click();
  await expect(filePeek(page)).toContainText(`KEY=${MARKER}`);
  await page.keyboard.press("Escape");
  await showRail(page, "Changes");
  await changedFiles(page)
    .filter({ hasText: `${MARKER}-name.ts` })
    .click();
  await expect(changesSheet(page)).toContainText(`export const ${MARKER}`);
  await page.keyboard.press("Escape");

  const stored = await storedText(page);
  expect(stored).toContain("sigo:files-rail-open");
  expect(stored, "browser storage").not.toContain(MARKER);
  expect(logged.join("\n"), "console").not.toContain(MARKER);
  expect(decodeURIComponent(requested.join("\n")), "URLs").not.toContain(MARKER);

  await signOutFromSidebar(page);
  await expect(page.getByText(MARKER)).toHaveCount(0);
  expect(await storedText(page)).not.toContain(MARKER);
});
