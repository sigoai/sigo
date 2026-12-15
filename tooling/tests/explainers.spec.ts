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

const publishedVersion = z.object({ id: z.uuid(), version: z.number().int() });
const enabled = { SIGO_EXPLAINERS_ENABLED: "true" };

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

async function captureDesignStates(page: Page, view: "recent" | "private") {
  if (!process.env.SIGO_DESIGN_SHOTS) return;
  await page.setViewportSize({ width: 1440, height: 900 });
  const board = view === "recent" ? "DeskExplainerList" : "DeskExplainerReader";
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveClass(
      theme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b).*$/,
    );
    await recordDesignShot(page, { board, state: { view }, theme });
  }
}

async function publish(
  service: TestService,
  token: string,
  payload: { title: string; html: string; id?: string },
) {
  const response = await service.fetch("/v1/explainers", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, sourceNote: "Based on the server retry contract." }),
  });
  expect(response.status).toBe(201);
  return publishedVersion.parse(await response.json());
}

function content(page: Page) {
  return page.frameLocator('iframe[title="Explainer content"]');
}

test("publishes into the open list and keeps place through a new version and Undo", async ({
  page,
}) => {
  const site = await startAccountSite({ bindings: enabled });
  const tall = (revision: string, color: string) => `<!doctype html>
    <html data-theme="author"><style>[data-theme=author] .article h1 { color: ${color} } p { margin: 30px }</style><body class="article" lang="en"><h1>${revision}</h1>
    ${Array.from({ length: 90 }, (_, index) => `<p>Retry step ${index + 1}</p>`).join("")}`;
  try {
    const { service } = site;
    const owner = await createTestAccount(await service.d1());
    await signInAs(page, service, owner.sessionToken);
    await page.goto(site.entry);
    await page.getByRole("link", { name: "Explainers", exact: true }).click();
    await expect(
      page.getByText("Ask an agent to explain something. It will appear here."),
    ).toBeVisible();

    const title = "How retries work";
    const first = await publish(service, owner.sessionToken, {
      title,
      html: tall("Original approach", "seagreen"),
    });
    await expect(page.getByRole("link", { name: new RegExp(title) })).toBeVisible();
    await captureDesignStates(page, "recent");
    await page.getByRole("link", { name: new RegExp(title) }).click();
    await expect(page.getByText("Only you", { exact: true })).toBeVisible();
    const original = content(page).getByRole("heading", { name: "Original approach" });
    await expect(original).toHaveCSS("color", "rgb(46, 139, 87)");
    await captureDesignStates(page, "private");
    const frameBody = content(page).locator("body");
    expect(await frameBody.evaluate((body) => body.ownerDocument.defaultView?.origin)).toBe("null");
    await frameBody.evaluate(async (body) => {
      const view = body.ownerDocument.defaultView;
      view?.scrollTo(0, 700);
      if (view)
        await new Promise<void>((resolve) =>
          view.requestAnimationFrame(() => view.requestAnimationFrame(() => resolve())),
        );
    });

    await publish(service, owner.sessionToken, {
      id: first.id,
      title,
      html: tall("Revised approach", "maroon"),
    });
    await expect(page.getByText("Updated to v2", { exact: false })).toBeVisible();
    await expect(content(page).getByRole("heading", { name: "Revised approach" })).toBeAttached();
    await expect
      .poll(() => frameBody.evaluate((body) => body.ownerDocument.defaultView?.scrollY))
      .toBe(700);

    await page.getByRole("button", { name: "Undo view" }).click();
    await expect(page.getByText("Viewing v1", { exact: true })).toBeVisible();
    await expect(original).toBeAttached();
    await expect
      .poll(() => frameBody.evaluate((body) => body.ownerDocument.defaultView?.scrollY))
      .toBe(700);
  } finally {
    await site.dispose();
  }
});

test("reopens cached metadata and bodies while the Service is offline", async ({ page }) => {
  const persistRoot = mkdtempSync(join(tmpdir(), "sigo-explainer-offline-"));
  const site = await startAccountSite({ bindings: enabled, persistRoot });
  try {
    const { service } = site;
    const owner = await createTestAccount(await service.d1());
    await publish(service, owner.sessionToken, {
      title: "Recently read",
      html: "<h1>Cached content</h1>",
    });
    await publish(service, owner.sessionToken, {
      title: "Never opened",
      html: "<h1>Fresh content</h1>",
    });
    await signInAs(page, service, owner.sessionToken);
    await page.goto(site.entry);
    await page.getByRole("link", { name: "Explainers", exact: true }).click();
    await page.getByRole("link", { name: /Recently read/ }).click();
    await expect(content(page).getByRole("heading", { name: "Cached content" })).toBeVisible();
    await page.getByRole("link", { name: "Back to Explainers" }).click();
    await service.restart(async () => {
      await expect(page.getByRole("link", { name: /Recently read/ })).toBeVisible();
      await page.getByRole("link", { name: /Never opened/ }).click();
      await expect(page.getByText("Explainer unavailable offline", { exact: true })).toBeVisible();
      await page.getByRole("link", { name: "Back to Explainers" }).click();
      await page.getByRole("link", { name: /Recently read/ }).click();
      await expect(page.getByText("Offline / Saved on this device", { exact: true })).toBeVisible();
      await expect(content(page).getByRole("heading", { name: "Cached content" })).toBeVisible();
    });
  } finally {
    await site.dispose();
    rmSync(persistRoot, { recursive: true, force: true });
  }
});

test("previews pages with stored scripts without executing them or navigating the reader", async ({
  page,
}) => {
  const site = await startAccountSite({ bindings: enabled });
  try {
    const { service } = site;
    const owner = await createTestAccount(await service.d1());
    await publish(service, owner.sessionToken, {
      title: "Interactive page",
      html: `<h1>Interactive</h1>
        <p id="trigger" onclick="document.body.dataset.handlerRan = 'yes'">Static text</p>
        <a id="script-link" href="javascript:document.body.dataset.linkRan = 'yes'">Script link</a>
        <script>document.body.dataset.scriptRan = 'yes'</script>
        <noscript><p>Static fallback text</p></noscript>`,
    });
    const version = await publish(service, owner.sessionToken, {
      title: "Static page",
      html: `<meta http-equiv="refresh" content="0;url=${site.webOrigin}/untrusted-navigation"><h1>Static</h1><form action="/unexpected"><button>Submit</button></form>`,
    });
    await signInAs(page, service, owner.sessionToken);
    const visited: string[] = [];
    page.on("request", (request) => {
      const url = request.url();
      if (url.endsWith("/untrusted-navigation") || url.endsWith("/unexpected")) visited.push(url);
    });
    await page.goto(site.entry);
    await page.getByRole("link", { name: "Explainers", exact: true }).click();
    await page.getByRole("link", { name: /Interactive page/ }).click();
    const preview = content(page);
    await expect(preview.getByRole("heading", { name: "Interactive" })).toBeVisible();
    await expect(preview.getByText("Static fallback text")).toBeVisible();
    await expect(preview.locator("script")).toHaveCount(1);
    await expect(preview.locator("body")).not.toHaveAttribute("data-script-ran");
    await expect(preview.locator("#trigger")).not.toHaveAttribute("onclick");
    await expect(preview.locator("#script-link")).not.toHaveAttribute("href");
    await page.getByRole("link", { name: "Back to Explainers" }).click();
    await page.getByRole("link", { name: /Static page/ }).click();
    await expect(content(page).getByRole("heading", { name: "Static" })).toBeAttached();
    await expect(content(page).getByRole("button", { name: "Submit" })).toHaveCount(0);
    expect(visited).toEqual([]);

    const raw = await service.fetch(`/v1/explainers/${version.id}/versions/1`, {
      headers: { Authorization: `Bearer ${owner.sessionToken}` },
    });
    expect(raw.headers.get("Content-Type")).toContain("application/json");
    expect(raw.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(raw.headers.get("Content-Security-Policy")).toContain("sandbox; default-src 'none'");
  } finally {
    await site.dispose();
  }
});

test("opens the Account's private Explainers through the Desktop proxy @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires a graphical session able to run Electron.",
  );
  test.setTimeout(120_000);
  const root = mkdtempSync(join(tmpdir(), "sigo-explainer-desktop-"));
  const github = fakeGitHub();
  let site: Awaited<ReturnType<typeof startAccountSite>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    site = await startAccountSite({ github, bindings: enabled });
    const { service } = site;
    const token = await signInOnWeb(service, github);
    await publish(service, token, {
      title: "How retry works",
      html: "<style>h1 { color: seagreen }</style><h1>How retry works</h1><p>Use the same request ID.</p><script>document.body.dataset.scriptRan = 'yes'</script>",
    });
    // The Account reader is available even when the configured isolated core is offline.
    app = await launchDesktop(root, service.origin, {
      env: { HC_SOCKET: join(root, "unused.sock") },
    });
    const window = await app.firstWindow({ timeout: 20_000 });
    await window.goto(new URL("/?settings=account", window.url()).href);
    await signInDesktop(app, window, service, github);
    await expect(window.getByRole("region", { name: "Account" })).toContainText("Ada Lovelace");
    await window.goto(new URL("/", window.url()).href);
    await window.getByRole("link", { name: "Explainers", exact: true }).click();
    await expect(window.getByRole("link", { name: /How retry works/ })).toBeVisible();
    await captureDesignStates(window, "recent");
    await window.getByRole("link", { name: /How retry works/ }).click();
    await expect(window.getByText("Only you", { exact: true })).toBeVisible();
    const heading = content(window).getByRole("heading", { name: "How retry works" });
    await expect(heading).toHaveCSS("color", "rgb(46, 139, 87)");
    await captureDesignStates(window, "private");
    expect(await heading.evaluate((element) => element.ownerDocument.defaultView?.origin)).toBe(
      "null",
    );
  } finally {
    await app?.close();
    await site?.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
