import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { cleanUp, evidenceDir, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

const terminalScreen = (pane: Locator) => pane.getByRole("region", { name: "Terminal screen" });
const dropOverlay = (pane: Locator) => pane.getByRole("region", { name: "Release to send file" });
const envFlag = process.env.SIGO_CAPTURE_DESIGN_REVIEW === "1";
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: "dark" });

async function withDropProbe(
  page: Page,
  verify: (
    pane: Locator,
    probe: Awaited<ReturnType<typeof startCore>>["probe"],
    local: LocalEnvironment,
  ) => Promise<void>,
  mode?: "bracketed-paste",
) {
  const root = mkdtempSync("/tmp/sigo-drop-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  try {
    core = await startCore(join(root, "core"), "drop-probe", undefined, mode ? { mode } : {});
    await seedSinglePaneSpace(core.socketPath);
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await page.addInitScript(() => {
      Reflect.set(window, "desktopWorkbench", {
        service: null,
        titleBar: "native",
        shortcuts: { sync: async () => {}, onCommand: () => () => {} },
        account: async () => ({ kind: "signed_out" }),
        environments: async () => undefined,
        onCompanionChange: () => () => {},
        onAccountChange: () => () => {},
        getPathForFile: (file: File) => file.name,
      });
    });
    await local.signIn(page);
    await page.goto(local.href);
    await page.getByRole("link", { name: "drop-probe", exact: true }).click();
    const pane = page.locator('[data-layout-pane="probe-pane"]');
    await expect(terminalScreen(pane)).toBeVisible();
    await expect(terminalScreen(pane).getByRole("listitem").first()).toContainText("KEYS[");
    await verify(pane, core.probe, local);
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
}

async function dispatchDrop(
  pane: Locator,
  phase: "hover" | "drop" | "leave",
  paths: readonly string[],
) {
  await pane.evaluate(
    (target, { phase, paths }) => {
      const dataTransfer = new DataTransfer();
      for (const path of paths) dataTransfer.items.add(new File([], path));
      for (const type of phase === "hover"
        ? ["dragenter", "dragover"]
        : [phase === "leave" ? "dragleave" : "drop"]) {
        target.dispatchEvent(
          new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }),
        );
      }
    },
    { phase, paths },
  );
}

test("drops a Desktop file into the local terminal as an absolute path without Enter", async ({
  page,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core and PTY probe");
  await withDropProbe(page, async (pane, probe) => {
    const paths = ["/Users/example/report.txt"];
    const tab = page.getByRole("tab", { name: "探针标签" });
    await tab.focus();
    await expect(pane.getByRole("textbox", { name: "Terminal input" })).not.toBeFocused();
    await dispatchDrop(tab, "drop", paths);
    await dispatchDrop(terminalScreen(pane), "hover", paths);
    const overlay = dropOverlay(pane);
    await expect(overlay).toContainText("Insert path into drop-probe");
    await expect(overlay).toContainText("Won't press Enter");
    if (envFlag)
      await page.screenshot({ path: join(evidenceDir("SIGO-600"), "local-drop.dark.png") });
    await dispatchDrop(terminalScreen(pane), "drop", paths);
    await expect(overlay).toBeHidden();
    await expect
      .poll(async () => (await probe()).keys)
      .toBe(Buffer.from("/Users/example/report.txt ").toString("hex"));
    await expect(pane.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    if (envFlag)
      writeFileSync(
        join(evidenceDir("SIGO-600"), "single-file-pty.json"),
        JSON.stringify(await probe(), null, 2),
      );
  });
});

test("drops multiple Desktop paths with shell quoting and bracketed paste", async ({ page }) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core and PTY probe");
  await withDropProbe(
    page,
    async (pane, probe) => {
      const paths = [
        "/Users/example/a+_=-:@%~,.txt",
        "/Users/example/终 端's.txt",
        "/Users/example/A folder",
      ];
      await dispatchDrop(terminalScreen(pane), "hover", paths);
      await expect(dropOverlay(pane)).toBeVisible();
      await dispatchDrop(terminalScreen(pane), "drop", paths);
      const expected =
        "\x1b[200~/Users/example/a+_=-:@%~,.txt '/Users/example/终 端'\\''s.txt' '/Users/example/A folder' \x1b[201~";
      await expect
        .poll(async () => (await probe()).keys)
        .toBe(Buffer.from(expected).toString("hex"));
      if (envFlag)
        writeFileSync(
          join(evidenceDir("SIGO-600"), "multiple-files-pty.json"),
          JSON.stringify(await probe(), null, 2),
        );
    },
    "bracketed-paste",
  );
});

test("rejects the whole Desktop drop when any path contains a control character", async ({
  page,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core and PTY probe");
  await withDropProbe(page, async (pane, probe) => {
    const paths = ["/Users/example/valid.txt", "/Users/example/bad\nname"];
    await dispatchDrop(terminalScreen(pane), "hover", paths);
    await expect(dropOverlay(pane)).toBeVisible();
    await dispatchDrop(terminalScreen(pane), "drop", paths);
    await expect(page.getByText("File drop unavailable", { exact: true })).toBeVisible();
    await expect(dropOverlay(pane)).toBeHidden();
    await terminalScreen(pane).click();
    await pane.getByRole("textbox", { name: "Terminal input" }).press("x");
    await expect.poll(async () => (await probe()).keys).toBe("78");
  });
});

test("blocks Desktop file drops while Observing and after a takeover during the drag", async ({
  page,
  browser,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core and PTY probe");
  await withDropProbe(page, async (pane, probe, local) => {
    const paths = ["/Users/example/report.txt"];
    await dispatchDrop(terminalScreen(pane), "hover", paths);
    await expect(dropOverlay(pane)).toContainText("Insert path into drop-probe");
    const other = await browser.newPage({ viewport: { width: 640, height: 720 } });
    try {
      await local.signIn(other);
      await other.goto(local.href);
      await other.getByRole("link", { name: "drop-probe", exact: true }).click();
      await expect(pane.locator('[data-slot="pane-other-input"]')).toContainText("just typed");
      await dispatchDrop(terminalScreen(pane), "drop", paths);
      await expect(page.getByText(/just took control.*Nothing was sent\./)).toBeVisible();
      await dispatchDrop(terminalScreen(pane), "hover", paths);
      await expect(dropOverlay(pane)).toContainText("Take control to insert");
      if (envFlag)
        await page.screenshot({ path: join(evidenceDir("SIGO-600"), "observing-drop.dark.png") });
      await dispatchDrop(terminalScreen(pane), "drop", paths);
      await expect(dropOverlay(pane)).toBeHidden();
      await other.getByRole("textbox", { name: "Terminal input" }).press("x");
      await expect.poll(async () => (await probe()).keys).toBe("78");
    } finally {
      await other.close();
    }
  });
});
