import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { signInOnWeb } from "../../apps/server/test/web-sign-in.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { launchDesktop, signInDesktop } from "./desktop-fixture.ts";

const origin = "https://pages.sigo.sh";
const bindings = {
  SIGO_EXPLAINERS_ENABLED: "true",
  SIGO_PUBLIC_EXPLAINERS_ENABLED: "true",
  SIGO_PUBLIC_EXPLAINERS_ORIGIN: origin,
};
const title = "Public retry contract";
const previewStyle =
  '<meta name="color-scheme" content="light dark"><style>body{font:16px system-ui;padding:2rem}p,details{line-height:1.6}</style>';
const html = `${previewStyle}<h1>Retry contract</h1><details><summary>Receipts</summary><p>Use the same request ID.</p></details>
  <script>document.body.dataset.scriptRan='yes'</script><a href="https://outside.example/escape">Outside</a>
  <form method="post" action="https://outside.example/submit"><button>Send</button></form>`;

async function publishExplainer(
  service: TestService,
  token: string,
  version: { id?: string; html?: string } = {},
) {
  const response = await service.fetch("/v1/explainers", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      title,
      html,
      sourceNote: "Based on the server retry contract.",
      ...version,
    }),
  });
  expect(response.status).toBe(201);
  return z.object({ id: z.uuid() }).parse(await response.json()).id;
}

async function openReview(page: Page) {
  await page.getByRole("button", { name: "Only you Share" }).click();
  const panel = page.getByRole("dialog", { name: "Share" });
  await panel.getByRole("button", { name: "Review and turn on…" }).click();
  const review = page.getByRole("dialog", { name: "Make this page public" });
  await expect(panel).not.toBeVisible();
  await expect(
    review.frameLocator('iframe[title="Public preview"]').getByText("Use the same request ID."),
  ).toBeVisible();
  return review;
}

async function capture(page: Page, board: string, view: string) {
  if (!process.env.SIGO_DESIGN_SHOTS) return;
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await recordDesignShot(page, { board, state: { view }, theme });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

async function checkPublicReviewStates(
  page: Page,
  service: TestService,
  token: string,
  id: string,
) {
  const credential = ["ghp", "B".repeat(36)].join("_");
  const panel = page.getByRole("dialog", { name: "Share" });
  const share = page.getByRole("button", { name: "Public v1 Share" });
  async function updateReview(nextHtml: string, version: number) {
    await publishExplainer(service, token, { id, html: nextHtml });
    await page.reload();
    if (!(await panel.isVisible())) await share.click();
    await panel.getByRole("button", { name: `Review v${version}…` }).click();
    const review = page.getByRole("dialog", { name: "Update the public page" });
    await expect(panel).not.toBeVisible();
    await expect(review.getByRole("button", { name: `Make v${version} public` })).toBeVisible();
    return review;
  }
  const secret = await updateReview(
    `${previewStyle}<h1>Retry contract</h1><!-- ${credential} --><p>${credential}</p>`,
    2,
  );
  await expect(secret.getByRole("button", { name: "Make v2 public" })).toBeDisabled();
  await secret.getByRole("button", { name: "Show on page, finding 2" }).click();
  const frame = secret.frameLocator('iframe[title="Public preview"]');
  await expect(frame.locator("[data-sigo-finding='2']")).toHaveAttribute(
    "data-sigo-finding-current",
    "",
  );
  await expect(frame.locator("body")).not.toContainText(credential);
  await capture(page, "DeskExplainerPublicReview", "secret");
  await secret.getByRole("button", { name: "Ask agent to remove" }).click();
  const draft = secret.getByRole("textbox", { name: "Draft for your agent" });
  await expect(draft).toHaveValue(new RegExp(`Explainer ${id}, version 2`));
  await expect(draft).not.toHaveValue(new RegExp(credential));
  await secret.getByRole("button", { name: "Not now" }).click();

  const suspicious = await updateReview(
    "<h1>Updated retry contract</h1><p>Review relay-02.corp.internal</p><p hidden>Hidden note</p>",
    3,
  );
  await expect(suspicious.getByText("Internal host name")).toBeVisible();
  await expect(suspicious.getByText("Hidden text")).toBeVisible();
  await expect(suspicious.getByRole("button", { name: "Make v3 public" })).toBeEnabled();
  await suspicious.getByRole("button", { name: "Show on page, finding 1" }).click();
  await expect(
    suspicious.frameLocator('iframe[title="Public preview"]').locator("[data-sigo-finding='1']"),
  ).toHaveAttribute("data-sigo-finding-current", "");
  await capture(page, "DeskExplainerPublicReview", "suspicious");
  const hostFinding = suspicious.getByRole("listitem").filter({ hasText: "Internal host name" });
  const askToRemove = hostFinding.getByRole("button", { name: "Ask agent to remove" });
  await expect(askToRemove).toBeVisible();
  await askToRemove.click();
  const advisoryDraft = suspicious.getByRole("textbox", { name: "Draft for your agent" });
  await expect(advisoryDraft).toHaveValue(/Remove the flagged information from Explainer/);
  await expect(advisoryDraft).toHaveValue(/Finding 1: Internal host name/);
  await expect(advisoryDraft).not.toHaveValue(/relay-02\.corp\.internal/);
  await suspicious.getByRole("button", { name: "Close draft" }).click();
  await suspicious.getByRole("button", { name: "Changes since v1" }).click();
  const diff = suspicious.frameLocator('iframe[title="Public preview"]');
  const modified = diff.locator('[data-sigo-change-kind="modified"]');
  await expect(modified).toHaveCount(2);
  await expect(modified.getByText("Updated retry contract", { exact: true })).toBeVisible();
  await expect(modified.filter({ hasText: "Page styling changed" })).toBeVisible();
  await expect(diff.locator('[data-sigo-change-kind="added"]').first()).toBeVisible();
  await expect(diff.locator('[data-sigo-change-kind="removed"]').first()).toBeVisible();
  await capture(page, "DeskExplainerPublicReview", "update");
  await suspicious.getByRole("button", { name: "Not now" }).click();
}

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

test("reviews and turns off an isolated public Explainer", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const site = await startAccountSite({ bindings });
  const outside = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  try {
    const { service } = site;
    const account = await createTestAccount(await service.d1());
    const id = await publishExplainer(service, account.sessionToken);
    const entry = new URL(site.entry);
    entry.searchParams.set("explainers", id);
    await signInAs(page, service, account.sessionToken);
    await page.goto(entry.href);
    const review = await openReview(page);
    await expect(review.getByText("No secrets found by automatic check")).toBeVisible();
    await capture(page, "DeskExplainerPublicReview", "clean");
    await review.getByRole("switch", { name: "Show my name" }).click();
    await expect(review.getByText(`By ${account.name}`, { exact: true })).toBeVisible();
    await capture(page, "DeskExplainerPublicReview", "named");
    await review.getByRole("switch", { name: "Show my name" }).click();
    await expect(review.getByText("Readers see no author")).toBeVisible();
    await review.getByRole("button", { name: "Phone", exact: true }).click();
    await expect(review.getByRole("button", { name: "Phone", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await review.getByRole("button", { name: "Make v1 public" }).click();
    await expect(review).toHaveCount(0);
    const publicButton = page.getByRole("button", { name: "Public v1 Share" });
    await expect(publicButton).toBeVisible();
    const panel = page.getByRole("dialog", { name: "Share" });
    if (!(await panel.isVisible())) await publicButton.click();
    await expect(panel.getByRole("switch", { name: "Public link" })).toBeInViewport();
    await expect(panel.getByRole("button", { name: "Public link options" })).toBeInViewport();
    await capture(page, "DeskExplainerShare", "public");
    const href = await panel.locator("[title^='https://pages.sigo.sh/e/']").getAttribute("title");
    expect(href).toBeTruthy();
    const worker = await service.miniflare.getWorker("sigo-explainer-public");
    await outside.route(`${origin}/**`, async (route) => {
      const response = await worker.fetch(route.request().url());
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    const requests: string[] = [];
    await outside.route("https://outside.example/**", (route) => {
      requests.push(route.request().url());
      return route.abort();
    });
    const reader = await outside.newPage();
    await reader.goto(href!);
    const pageContent = reader.frameLocator('iframe[title="Explainer content"]');
    await expect(pageContent.getByText("Use the same request ID.")).toBeVisible();
    await expect(pageContent.locator("body")).not.toHaveAttribute("data-script-ran");
    expect(
      await pageContent.locator("body").evaluate((node) => node.ownerDocument.defaultView?.origin),
    ).toBe("null");
    await expect(pageContent.getByRole("button", { name: "Send" })).toHaveCount(0);
    await pageContent.getByRole("link", { name: "Outside" }).click();
    expect(requests).toEqual([]);
    await expect(reader.getByRole("contentinfo")).toContainText("Content is not verified by Sigo");
    await capture(reader, "WebExplainerPublic", "published");
    await reader.setViewportSize({ width: 390, height: 844 });
    await expect(reader.getByRole("contentinfo")).toBeInViewport();
    await capture(reader, "WebExplainerPublicPhone", "published");
    await page.bringToFront();
    await checkPublicReviewStates(page, service, account.sessionToken, id);
    if (!(await panel.isVisible())) await publicButton.click();
    await panel.getByRole("switch", { name: "Public link" }).click();
    await capture(page, "DeskExplainerShare", "turn-off");
    await panel.getByRole("button", { name: "Turn off", exact: true }).click();
    await expect(page.getByRole("button", { name: "Only you Share" })).toBeVisible();
    await reader.reload();
    await expect(reader.getByRole("heading", { name: "This link is turned off" })).toBeVisible();
    await expect(reader).toHaveTitle("This link is turned off");
    await capture(reader, "WebExplainerPublicPhone", "off");
    await reader.setViewportSize({ width: 1440, height: 900 });
    await capture(reader, "WebExplainerPublic", "off");
  } finally {
    await outside.close();
    await site.dispose();
  }
});

test("approves a reviewed version through the Desktop Account proxy @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires a graphical session able to run Electron.",
  );
  test.setTimeout(120_000);
  const root = mkdtempSync(join(tmpdir(), "sigo-explainer-public-desktop-"));
  const github = fakeGitHub();
  const site = await startAccountSite({ github, bindings });
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    const token = await signInOnWeb(site.service, github);
    const id = await publishExplainer(site.service, token);
    app = await launchDesktop(root, site.service.origin, {
      env: { HC_SOCKET: join(root, "unused.sock") },
    });
    const page = await app.firstWindow({ timeout: 20_000 });
    await page.goto(new URL("/?settings=account", page.url()).href);
    await signInDesktop(app, page, site.service, github, "keyboard");
    await page.goto(new URL(`/?explainers=${id}`, page.url()).href);
    const review = await openReview(page);
    await expect(review.getByText("No secrets found by automatic check")).toBeVisible();
    await capture(page, "DeskExplainerPublicReview", "clean");
    await review.getByRole("switch", { name: "Show my name" }).click();
    await expect(review.getByText("Readers see no author")).toHaveCount(0);
    await capture(page, "DeskExplainerPublicReview", "named");
    await review.getByRole("button", { name: "Make v1 public" }).press("Enter");
    await expect(page.getByRole("button", { name: "Public v1 Share" })).toBeVisible();
    await checkPublicReviewStates(page, site.service, token, id);
  } finally {
    await app?.close();
    await site.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
