import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication } from "@playwright/test";

import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";

// DeskAppearance (SIGO-88): Switching Appearance to Compact sets data-density=compact on the root element and
// shrinks sidebar Space rows; choosing Light removes the dark class and persists across window reloads.
// Expected row heights come from the design board (28px in Main; 24px one step down on the 4px grid in Compact), not from implementation tokens.

let site: AccountSite | undefined;
let root: string | undefined;
let app: ElectronApplication | undefined;
const cores: Awaited<ReturnType<typeof startCore>>[] = [];

test.afterEach(async () => {
  await app?.close();
  await site?.dispose();
  await Promise.allSettled(cores.splice(0).map((core) => core.stop()));
  if (root) rmSync(root, { recursive: true, force: true });
  app = undefined;
  site = undefined;
  root = undefined;
});

const workbench = "sigo-local://workbench/";

test("appearance settings switch density to compact and theme to light and persist across reopen @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !process.env.SIGO_TEST_HC,
    "需要可运行 Electron 的图形会话及隔离测试用的 hc。",
  );
  test.setTimeout(90_000);
  root = mkdtempSync("/tmp/hbda-");
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  cores.push(await startCore(join(root, "a"), "probe", join(root, "herdr-core", "core-a.sock")));
  site = await startAccountSite();
  app = await launchDesktop(root, site.service.origin);
  const window = await app.firstWindow({ timeout: 10_000 });

  // Layout has one Space so the sidebar Spaces section shows one row (new Space entry is sidebar `+`, SIGO-101).
  const core = cores[0]!;
  const seeded = await layoutRpc(core.socketPath, "doc.set", {
    version: 0,
    value: {
      spaces: [
        {
          id: "sp-agents",
          name: "Agents",
          folder: "",
          tabs: [
            {
              id: "tb-agents",
              name: "Main",
              root: {
                type: "row",
                id: "tb-agents",
                children: [{ id: "p-agents", type: "block", content: { terminal: "t7" } }],
              },
            },
          ],
        },
      ],
    },
  });
  expect(seeded.result).toEqual({ version: 1 });
  const spaceRow = window.locator('[data-slot="space-row"]').first();
  await expect(spaceRow).toBeVisible();
  const height = () => spaceRow.evaluate((element) => element.getBoundingClientRect().height);
  expect(await height()).toBe(28);
  expect(await window.evaluate(() => document.documentElement.dataset.density)).toBeUndefined();

  await window.goto(`${workbench}?settings=appearance`);
  const compact = window.getByRole("radio", { name: "Compact" });
  await compact.click();
  await expect(compact).toBeChecked();
  expect(await window.evaluate(() => document.documentElement.dataset.density)).toBe("compact");

  await window.getByRole("radio", { name: "Light" }).click();
  expect(await window.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(
    false,
  );

  await window.goto(workbench);
  await expect(spaceRow).toBeVisible();
  expect(await height()).toBe(24);
  expect(await window.evaluate(() => document.documentElement.dataset.density)).toBe("compact");
  expect(await window.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(
    false,
  );
});
