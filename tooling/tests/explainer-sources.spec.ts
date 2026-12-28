import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { openMyExplainers } from "./web-shell-page.ts";

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

test("shows source statuses and keeps the last comparison when no Computer is online", async ({
  page,
}) => {
  const site = await startAccountSite({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  try {
    const { service } = site;
    const owner = await createTestAccount(await service.d1());
    const headers = {
      Authorization: `Bearer ${owner.sessionToken}`,
      "Content-Type": "application/json",
    };
    const base = "/v1/explainers";
    const sourceFiles = ["src/was.ts", "src/deleted.ts", "src/stable.ts"];
    const repository = { root: "/fixture", commit: "a".repeat(40), sourceFiles };
    const seeds = [
      { title: "Changed checkout", repository },
      { title: "Unchanged checkout", repository },
      { title: "Unavailable checkout", repository },
      { title: "Unlisted checkout", repository: undefined },
    ];
    for (const [index, seed] of seeds.entries()) {
      const response = await service.fetch(base, {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: seed.title,
          html: `<h1>${seed.title}</h1>`,
          sourceNote: "Source fixture",
          origin: { repository: seed.repository },
        }),
      });
      expect(response.status).toBe(201);
      if (index > 1) continue;
      const { id } = z.object({ id: z.uuid() }).parse(await response.json());
      const comparison = await service.fetch(`${base}/${id}/versions/1/source-comparison`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          baselineCommit: repository.commit,
          targetCommit: "b".repeat(40),
          branch: "main",
          comparedAt: Date.now(),
          total: 3,
          changes:
            index === 0
              ? [
                  {
                    path: "src/was.ts",
                    newPath: "src/is.ts",
                    kind: "renamed",
                    added: 1,
                    removed: 1,
                  },
                  { path: "src/deleted.ts", newPath: null, kind: "deleted", added: 0, removed: 2 },
                ]
              : [],
        }),
      });
      expect(comparison.status).toBe(200);
    }
    await signInAs(page, service, owner.sessionToken);
    await page.goto(site.entry);
    await openMyExplainers(page);
    const cases = [
      { label: "2 source files changed", detail: "2 of 3 source files changed" },
      { label: "No source changes", detail: "No changes in the 3 listed files" },
      { label: "Sources not compared", detail: "Source files not compared" },
      { label: "No source files", detail: "No source files listed" },
    ];
    for (const [index, state] of cases.entries()) {
      await page.getByRole("link", { name: new RegExp(`^${seeds[index]!.title}\\b`) }).click();
      const trigger = page.getByRole("button", { name: state.label, exact: true });
      await trigger.focus();
      await page.keyboard.press("Enter");
      const popover = page.getByRole("dialog", { name: "Source files" });
      await expect(popover.getByRole("heading", { name: state.detail, exact: true })).toBeVisible();
      if (index === 0) {
        await expect(popover.getByText("Renamed", { exact: true })).toBeVisible();
        await expect(popover.getByText("Deleted", { exact: true })).toBeVisible();
        await expect(
          popover.getByText("locally known main branch", { exact: false }),
        ).toBeVisible();
        await expect(
          popover.getByText("None of your online Computers", { exact: false }),
        ).toBeVisible();
        await expect(
          popover.getByRole("button", { name: "View differences", exact: true }),
        ).toBeVisible();
      }
      await expect(popover.getByText(/Outdated|Up to date/)).toHaveCount(0);
      const states = ["sources", "sources-unchanged", "sources-unavailable", "no-sources"];
      if (process.env.SIGO_DESIGN_SHOTS) {
        for (const theme of ["light", "dark"] as const) {
          await page.emulateMedia({ colorScheme: theme });
          await recordDesignShot(page, {
            board: "DeskExplainerReader",
            state: { view: states[index]! },
            theme,
          });
        }
      }
      if (index === 0) {
        await popover.getByRole("button", { name: "View differences", exact: true }).click();
        await expect(
          popover.getByText("These differences are unavailable on your online Computers."),
        ).toBeVisible();
        await popover.getByRole("button", { name: "Back to source files" }).click();
      }
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
      await page.getByRole("link", { name: "Back to Explainers" }).click();
    }
  } finally {
    await site.dispose();
  }
});
