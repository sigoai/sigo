import { expect, type Locator, type Page } from "@playwright/test";

export function terminalCanvas(scope: Page | Locator) {
  return scope.getByRole("region", { name: "Terminal screen" }).locator("canvas");
}

type SceneStage =
  | { until: "painted"; target: Locator; read: (canvas: Locator) => Promise<string>; text: string }
  | { until: "address"; url: string }
  | { until: "interactive"; target: Locator; url?: string };

/** Canvas visibility, URL commit, and sizing each have separate acceptance conditions. */
export async function waitForScene(page: Page, stage: SceneStage) {
  if ("url" in stage && stage.url) await expect(page).toHaveURL(stage.url);
  if (stage.until === "painted") {
    const canvas = terminalCanvas(stage.target);
    await expect(canvas).toBeVisible();
    await expect.poll(() => stage.read(canvas)).toContain(stage.text);
  }
  if (stage.until === "interactive") {
    // Terminal parsing and software rendering queue up when the full suite runs in parallel, so handoff takes longer than a solo run; handoff itself has a 10s timeout.
    await expect(terminalCanvas(stage.target)).toBeVisible({ timeout: 15_000 });
    await expect(
      page.locator("[data-scene-handoff], .workbench-tree[data-scene-sizing]"),
    ).toHaveCount(0, { timeout: 15_000 });
    await expect(stage.target.getByRole("textbox", { name: "Terminal input" })).toBeEnabled();
  }
}

export async function terminalShareUrl(page: Page, link: Locator) {
  const href = await link.getAttribute("href");
  if (!href) throw new Error("Terminal link has no href.");
  return new URL(href, page.url());
}

export async function openWorkbenchTerminal(page: Page, link: Locator, target: Locator) {
  const share = await terminalShareUrl(page, link);
  await link.click();
  const workbenchPath = share.pathname.split("/terminals/")[0];
  await expect(page).toHaveURL(
    (current) =>
      current.pathname === workbenchPath &&
      current.searchParams.get("service") === share.searchParams.get("service"),
  );
  await waitForScene(page, { until: "interactive", target });
}
