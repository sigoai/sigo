import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { signInOnWeb } from "../../apps/server/test/web-sign-in.ts";
import { addWorkspaceMember, seedWorkspaces } from "../../apps/server/test/workspaces.ts";
import { signInAs, startAccountSite, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { launchDesktop, signInDesktop } from "./desktop-fixture.ts";
import { runHostDaemon } from "./host-daemon-fixture.ts";
import { readLocalEnvironmentId, signInLocalOwner } from "./local-environment.ts";

const publishedVersion = z.object({ id: z.uuid(), version: z.number().int() });
const enabled = { SIGO_EXPLAINERS_ENABLED: "true" };
const axeSource = readFileSync(
  createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
  "utf8",
);

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

type ExplainerView =
  | "mine"
  | "empty"
  | "private"
  | "new-version"
  | "source-note"
  | "offline"
  | "offline-uncached"
  | "error"
  | "loading"
  | "light-page"
  | "history"
  | "history-limited"
  | "earlier-version"
  | "differences"
  | "card-menu"
  | "delete-confirm"
  | "after-delete"
  | "recently-deleted"
  | "older"
  | "search";

async function captureDesignStates(page: Page, view: ExplainerView) {
  if (!process.env.SIGO_DESIGN_SHOTS) return;
  await page.setViewportSize({ width: 1440, height: 900 });
  const list = [
    "mine",
    "empty",
    "card-menu",
    "after-delete",
    "recently-deleted",
    "older",
    "search",
  ].includes(view);
  const board = list ? "DeskExplainerList" : "DeskExplainerReader";
  await page.evaluate(axeSource);
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveClass(
      theme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b).*$/,
    );
    await recordDesignShot(page, { board, state: { view }, theme });
    const violations = await page.evaluate(async () => {
      const { axe } = window as unknown as {
        axe: {
          run: (
            context: { include: string[] },
            options: unknown,
          ) => Promise<{ violations: { id: string; nodes: { target: unknown[] }[] }[] }>;
        };
      };
      const result = await axe.run(
        { include: ['[data-slot="explainers-view"], [role="dialog"][aria-label="Source note"]'] },
        {
          runOnly: {
            type: "tag",
            values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
          },
        },
      );
      return result.violations.map(({ id, nodes }) => ({
        id,
        targets: nodes.map(({ target }) => target),
      }));
    });
    expect(violations, `${board} ${view} ${theme} accessibility`).toEqual([]);
  }
}

async function captureSharing(page: Page, board: string, view: string) {
  if (!process.env.SIGO_DESIGN_SHOTS) return;
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveClass(
      theme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b).*$/,
    );
    await recordDesignShot(page, { board, state: { view }, theme });
  }
  await page.emulateMedia({ colorScheme: "light" });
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

test("publishes into the open list and keeps place when the reader shows a new version", async ({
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
      page.getByRole("heading", { name: "Ask an agent to explain something" }),
    ).toBeVisible();

    await captureDesignStates(page, "empty");

    const title = "How retries work";
    const first = await publish(service, owner.sessionToken, {
      title,
      html: tall("Original approach", "seagreen"),
    });
    await expect(page.getByRole("link", { name: new RegExp(title) })).toBeVisible();
    await captureDesignStates(page, "mine");
    await page.getByRole("link", { name: new RegExp(title) }).click();
    await expect(page.getByText("Only you", { exact: true })).toBeVisible();
    const reader = page.getByRole("region", { name: "Explainer reader" });
    await expect(reader.locator("header")).toHaveCSS("height", "52px");
    const original = content(page).getByRole("heading", { name: "Original approach" });
    await expect(original).toHaveCSS("color", "rgb(46, 139, 87)");
    await captureDesignStates(page, "private");
    await expect(page.getByText("Based on the server retry contract.")).toHaveCount(0);
    const more = page.getByRole("button", { name: "More actions" });
    await more.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Source note" }).press("Enter");
    const note = page.getByRole("dialog", { name: "Source note" });
    await expect(note.getByText("Only you")).toBeVisible();
    await expect(note.getByText("Based on the server retry contract.")).toBeVisible();
    await captureDesignStates(page, "source-note");
    await page.keyboard.press("Escape");
    await expect(note).toHaveCount(0);
    await expect(more).toBeFocused();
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
    await expect(page.getByText("v2 is ready", { exact: true })).toBeVisible();
    await expect(original).toBeAttached();
    const revised = content(page).getByRole("heading", { name: "Revised approach" });
    await expect(revised).toHaveCount(0);
    await expect
      .poll(() => frameBody.evaluate((body) => body.ownerDocument.defaultView?.scrollY))
      .toBe(700);

    await captureDesignStates(page, "new-version");
    await page.getByRole("button", { name: "Show", exact: true }).click();
    await expect(revised).toBeAttached();
    await expect(page.getByText("v2 is ready", { exact: true })).toHaveCount(0);
    await expect
      .poll(() => frameBody.evaluate((body) => body.ownerDocument.defaultView?.scrollY))
      .toBe(700);

    await page.getByRole("link", { name: "Back to Explainers" }).click();
    await page.getByRole("link", { name: new RegExp(title) }).click();
    await expect(revised).toBeAttached();
    await expect(page.getByText("v2 is ready", { exact: true })).toHaveCount(0);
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
      await expect(page.getByRole("heading", { name: "Not saved on this device" })).toBeVisible();
      await captureDesignStates(page, "offline-uncached");
      await page.getByRole("link", { name: "Back to Explainers" }).click();
      await page.getByRole("link", { name: /Recently read/ }).click();
      await expect(page.getByText("Offline / Saved on this device", { exact: true })).toBeVisible();
      await captureDesignStates(page, "offline");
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

test("shows an opening state and retries a failed Explainer request", async ({ page }) => {
  const site = await startAccountSite({ bindings: enabled });
  let finishOpening!: () => void;
  const loading = new Promise<void>((resolve) => {
    finishOpening = resolve;
  });
  try {
    const { service } = site;
    const owner = await createTestAccount(await service.d1());
    const explainer = await publish(service, owner.sessionToken, {
      title: "Retry opening",
      html: "<h1>Opened after retry</h1>",
    });
    await signInAs(page, service, owner.sessionToken);
    const url = new URL(`/v1/explainers/${explainer.id}/versions/1`, service.origin).href;
    await page.route(url, async (route) => {
      await loading;
      await route.fulfill({
        status: 503,
        headers: { "access-control-allow-origin": site.webOrigin },
      });
    });
    await page.goto(site.entry);
    await page.getByRole("link", { name: "Explainers", exact: true }).click();
    await page.getByRole("link", { name: /Retry opening/ }).click();
    await expect(page.getByRole("status", { name: "Opening Explainer" })).toBeVisible();
    await captureDesignStates(page, "loading");
    finishOpening();
    await expect(page.getByRole("heading", { name: "This page did not open" })).toBeVisible();
    await captureDesignStates(page, "error");
    await page.unroute(url);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(content(page).getByRole("heading", { name: "Opened after retry" })).toBeVisible();
  } finally {
    finishOpening();
    await site.dispose();
  }
});

test("keeps a light-only Explainer on light paper in the dark shell", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  const site = await startAccountSite({ bindings: enabled });
  try {
    const { service } = site;
    const owner = await createTestAccount(await service.d1());
    await publish(service, owner.sessionToken, {
      title: "Print layout",
      html: `<!doctype html><meta name="color-scheme" content="only   light">
        <style>html { background: Canvas; color: CanvasText } h1 { color: seagreen }</style>
        <h1>Print layout</h1><p>Read on light paper.</p>`,
    });
    await publish(service, owner.sessionToken, {
      title: "Adaptive layout",
      html: `<!doctype html><meta name="color-scheme" content="light dark">
        <style>h1 { color: seagreen } @media (prefers-color-scheme: dark) { h1 { color: teal } }</style>
        <h1>Adaptive layout</h1>`,
    });
    await signInAs(page, service, owner.sessionToken);
    await page.goto(site.entry);
    await page.getByRole("link", { name: "Explainers", exact: true }).click();
    await page.getByRole("link", { name: /Print layout/ }).click();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await expect(content(page).locator("html")).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await expect(content(page).getByText("Read on light paper.")).toHaveCSS(
      "color",
      "rgb(0, 0, 0)",
    );
    await captureDesignStates(page, "light-page");
    await expect(content(page).getByRole("heading", { name: "Print layout" })).toHaveCSS(
      "color",
      "rgb(46, 139, 87)",
    );
    await page.getByRole("link", { name: "Back to Explainers" }).click();
    await page.getByRole("link", { name: /Adaptive layout/ }).click();
    const adaptive = content(page).getByRole("heading", { name: "Adaptive layout" });
    await expect(adaptive).toHaveCSS("color", "rgb(0, 128, 128)");
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    await expect(adaptive).toHaveCSS("color", "rgb(46, 139, 87)");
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
    const headers = { Authorization: `Bearer ${token}` };
    const user = z
      .object({ user: z.object({ id: z.string(), name: z.string(), email: z.string() }) })
      .parse(await (await service.fetch("/api/auth/get-session", { headers })).json()).user;
    const d1 = await service.d1();
    const workspaceId = crypto.randomUUID();
    await seedWorkspaces(
      d1,
      { accountId: user.id, name: user.name, email: user.email, sessionToken: token },
      [{ id: workspaceId, name: "Payments", key: "PAY" }],
    );
    const initial = await publish(service, token, {
      title: "How retry works",
      html: "<style>h1 { color: seagreen }</style><h1>How retry works</h1><p>Use the same request ID.</p><script>document.body.dataset.scriptRan = 'yes'</script>",
    });
    // The Account reader is available even when the configured isolated core is offline.
    app = await launchDesktop(root, service.origin, {
      env: { HC_SOCKET: join(root, "unused.sock") },
    });
    const window = await app.firstWindow({ timeout: 20_000 });
    await window.goto(new URL("/?settings=account", window.url()).href);
    await signInDesktop(app, window, service, github, "keyboard");
    await expect(window.getByRole("region", { name: "Account" })).toContainText("Ada Lovelace");
    await window.goto(new URL("/", window.url()).href);
    await window.getByRole("link", { name: "Explainers", exact: true }).press("Enter");
    await expect(window.getByRole("link", { name: /How retry works/ })).toBeVisible();
    await captureDesignStates(window, "mine");
    await window.getByRole("textbox", { name: "Search titles and text" }).fill("request ID");
    const results = window.getByRole("list", { name: "Search results" });
    await expect(results.locator("mark")).toHaveText("request ID");
    await results.getByRole("link", { name: /How retry works/ }).press("Enter");
    await expect(window.getByText("Only you", { exact: true })).toBeVisible();
    const heading = content(window).getByRole("heading", { name: "How retry works" });
    await expect(heading).toHaveCSS("color", "rgb(46, 139, 87)");
    await captureDesignStates(window, "private");
    expect(await heading.evaluate((element) => element.ownerDocument.defaultView?.origin)).toBe(
      "null",
    );
    await window.getByRole("button", { name: "Only you Share" }).press("Enter");
    const panel = window.getByRole("dialog", { name: "Share" });
    await panel.getByRole("combobox", { name: "Workspace" }).selectOption(workspaceId);
    await panel.getByRole("switch", { name: "Share with Payments" }).press("Enter");
    await expect(panel.getByRole("button", { name: "Copy link" })).toBeVisible();
    await expect(window.getByRole("button", { name: "Payments Share" })).toBeVisible();
    await captureSharing(window, "DeskExplainerShare", "workspace");
    const shareSwitch = panel.getByRole("switch", { name: "Share with Payments" });
    await expect(shareSwitch).toBeEnabled();
    await shareSwitch.press("Enter");
    await expect(panel.getByRole("button", { name: "Stop sharing" })).toBeVisible();
    await panel.getByRole("button", { name: "Stop sharing" }).press("Enter");
    await expect(window.getByRole("button", { name: "Only you Share" })).toBeVisible();
    await window.getByRole("button", { name: "Discussion, 0 follow-ups" }).press("Enter");
    const discussion = window.getByRole("complementary", { name: "Discussion" });
    await expect(discussion.getByText("Select text or a diagram to ask a question.")).toBeVisible();
    await window.getByRole("button", { name: "Close discussion" }).press("Enter");
    await publish(service, token, {
      id: initial.id,
      title: "How retry works",
      html: "<h1>Revised retries</h1><p>Retain the receipt.</p>",
    });
    await expect(window.getByText("v2 is ready", { exact: true })).toBeVisible();
    await window.getByRole("button", { name: /version history/i }).press("Enter");
    await expect(window.getByText("Published an update")).toBeVisible();
    await captureDesignStates(window, "history");
    await window.getByRole("button", { name: /v1 First publication/ }).press("Enter");
    await window.getByRole("button", { name: "Compare with v2" }).press("Enter");
    await expect(content(window).locator("ins").first()).toHaveText("Revised retries");
    await captureDesignStates(window, "differences");
    await window.getByRole("button", { name: "Done", exact: true }).press("Enter");
    await window.getByRole("button", { name: "Restore as v3" }).press("Enter");
    await expect(window.getByRole("button", { name: /version history/i })).toHaveText("v3");
    await window.getByRole("button", { name: "More actions" }).press("Enter");
    await window.getByRole("menuitem", { name: /Delete/ }).press("Enter");
    await captureDesignStates(window, "delete-confirm");
    await window
      .getByRole("alertdialog")
      .getByRole("button", { name: "Delete", exact: true })
      .press("Enter");
    await window.getByRole("button", { name: "Undo", exact: true }).press("Enter");
    await expect(window.getByRole("link", { name: /How retry works/ })).toBeVisible();
  } finally {
    await app?.close();
    await site?.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("compares and restores a version before deleting and recovering the Explainer", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const site = await startAccountSite({ bindings: enabled });
  try {
    const { service } = site;
    const owner = await createTestAccount(await service.d1());
    const title = "Explainer lifecycle";
    const first = await publish(service, owner.sessionToken, {
      title,
      html: "<h1>Architecture</h1><p>The original passage.</p><p>A shared passage.</p>",
    });
    await publish(service, owner.sessionToken, {
      id: first.id,
      title,
      html: "<h1>Architecture</h1><p>The revised passage.</p><p>A shared passage.</p>",
    });
    await signInAs(page, service, owner.sessionToken);
    await page.goto(site.entry);
    await page.getByRole("link", { name: "Explainers", exact: true }).click();
    await page.getByRole("link", { name: new RegExp(title) }).click();
    await expect(content(page).getByText("The revised passage.")).toBeVisible();
    await page.getByRole("button", { name: /version history/i }).click();
    await expect(page.getByText("First publication")).toBeVisible();
    await captureDesignStates(page, "history");
    await page.getByRole("button", { name: /v1 First publication/ }).click();
    await expect(content(page).getByText("The original passage.")).toBeVisible();
    await captureDesignStates(page, "earlier-version");
    await page.getByRole("button", { name: "Compare with v2" }).click();
    await expect(content(page).locator("del")).toHaveText("The original passage.");
    await expect(content(page).locator("ins")).toHaveText("The revised passage.");
    await captureDesignStates(page, "differences");
    await page.getByRole("button", { name: "Next change" }).click();
    await expect(page.getByText("2 of 2")).toBeVisible();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await page.getByRole("button", { name: "Restore as v3" }).click();
    await expect(content(page).getByText("The original passage.")).toBeVisible();
    await expect(page.getByRole("button", { name: /version history/i })).toHaveText("v3");
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: /Delete/ }).click();
    await captureDesignStates(page, "delete-confirm");
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await expect(page.getByRole("link", { name: new RegExp(title) })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
    await captureDesignStates(page, "after-delete");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(page.getByRole("link", { name: new RegExp(title) })).toBeVisible();
    await page.getByRole("button", { name: `Actions for ${title}` }).click();
    await captureDesignStates(page, "card-menu");
    await page.getByRole("menuitem", { name: /Delete/ }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await page.getByRole("button", { name: "More Explainer list actions" }).click();
    await page.getByRole("menuitem", { name: "Recently deleted" }).click();
    await expect(page.getByText("30 days left")).toBeVisible();
    await captureDesignStates(page, "recently-deleted");
    await page.getByRole("button", { name: `Restore ${title}` }).click();
    await page.getByRole("button", { name: "Back to Explainers" }).click();
    await expect(page.getByRole("link", { name: new RegExp(title) })).toBeVisible();
  } finally {
    await site.dispose();
  }
});

test("opens a 30-day-old Explainer from Older and returns it to Mine", async ({ page }) => {
  const site = await startAccountSite({ bindings: enabled });
  try {
    const { service } = site;
    const owner = await createTestAccount(await service.d1());
    const title = "An older explanation";
    await publish(service, owner.sessionToken, { title, html: "<p>Previously published.</p>" });
    const list = await service.fetch("/v1/explainers", {
      headers: { Authorization: `Bearer ${owner.sessionToken}` },
    });
    const time = z
      .object({
        items: z.tuple([z.object({ createdAt: z.number() })]),
      })
      .parse(await list.json()).items[0].createdAt;
    await signInAs(page, service, owner.sessionToken);
    await page.goto(site.entry);
    await page.clock.setFixedTime(new Date(time + 30 * 24 * 60 * 60 * 1000));
    await page.getByRole("link", { name: "Explainers", exact: true }).click();
    await expect(page.getByRole("link", { name: new RegExp(title) })).toHaveCount(0);
    await page.getByRole("button", { name: /Older/ }).click();
    await expect(page.getByRole("list", { name: "Older" }).getByRole("link")).toContainText(title);
    await captureDesignStates(page, "older");
    await page.getByRole("link", { name: new RegExp(title) }).click();
    await expect(content(page).getByText("Previously published.")).toBeVisible();
    await page.getByRole("link", { name: "Back to Explainers" }).click();
    await expect(page.getByRole("list", { name: "Mine" }).getByRole("link")).toContainText(title);
  } finally {
    await site.dispose();
  }
});

test("finds Explainer body matches and scrolls the isolated reader to the text", async ({
  page,
}) => {
  const site = await startAccountSite({ bindings: enabled });
  try {
    const owner = await createTestAccount(await site.service.d1());
    await signInAs(page, site.service, owner.sessionToken);
    await publish(site.service, owner.sessionToken, {
      title: "Routing strategy",
      html: '<h1>Request handling</h1><div style="height:1000px"></div><p>控制流和重试策略</p>',
    });
    await page.goto(site.entry);
    await page.getByRole("link", { name: "Explainers", exact: true }).click();
    const search = page.getByRole("textbox", { name: "Search titles and text" });
    await search.fill("重试");
    const row = page.getByRole("list", { name: "Search results" }).getByRole("link");
    await expect(row).toContainText("Routing strategy");
    await expect(row.locator("mark")).toHaveText("重试");
    await captureDesignStates(page, "search");
    await row.click();
    const body = content(page).locator("body");
    await expect
      .poll(() => body.evaluate((node) => node.ownerDocument.defaultView?.scrollY))
      .toBeGreaterThan(200);
    await expect
      .poll(() =>
        body.evaluate((node) =>
          node.ownerDocument.defaultView?.CSS.highlights.has("explainer-search"),
        ),
      )
      .toBe(true);
  } finally {
    await site.dispose();
  }
});

test("opens an Explainer body hit from the Command palette", async ({ context, page }) => {
  const root = mkdtempSync("/tmp/sigo-ep-");
  const core = await startCore(join(root, "core"), "explainer-palette");
  let stop: (() => Promise<void>) | undefined;
  let service: TestService | undefined;
  try {
    const stateDirectory = join(root, "state");
    const daemon = runHostDaemon(
      {
        PATH: process.env.PATH,
        HOME: root,
        XDG_CONFIG_HOME: join(root, "config"),
        XDG_DATA_HOME: join(root, "data"),
        XDG_STATE_HOME: join(root, "cache"),
        SIGO_STATE_DIR: stateDirectory,
        SIGO_PORT: "0",
        SIGO_WEB_ASSETS: new URL("../../apps/web/dist", import.meta.url).pathname,
        HC_SOCKET: core.socketPath,
      },
      15_000,
    );
    stop = daemon.stop;
    const origin = await daemon.origin;
    const environmentId = await readLocalEnvironmentId(origin);
    ({ service } = await startLocalService({ webOrigin: origin, bindings: enabled }));
    const owner = await createTestAccount(await service.d1());
    await publish(service, owner.sessionToken, {
      title: "Queue internals",
      html: '<h1>Queue internals</h1><div style="height:1000px"></div><p>控制流和重试策略</p>',
    });
    await signInLocalOwner(context, stateDirectory, origin);
    await signInAs(page, service, owner.sessionToken);
    const url = new URL(`/computers/${environmentId}`, origin);
    url.searchParams.set("service", service.origin.origin);
    await page.goto(url.href);
    await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.getByRole("combobox").fill("重试");
    const hit = palette.getByRole("option", { name: /Queue internals/ });
    await expect(hit).toContainText("Explainer");
    await expect(hit).toContainText("重试");
    if (process.env.SIGO_DESIGN_SHOTS) {
      for (const theme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await expect(page.locator("html")).toHaveClass(
          theme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b).*$/,
        );
        await recordDesignShot(page, {
          board: "DeskExplainerEntry",
          state: { view: "search" },
          theme,
        });
      }
    }
    await hit.click();
    await expect(palette).toHaveCount(0);
    const body = content(page).locator("body");
    await expect
      .poll(() => body.evaluate((node) => node.ownerDocument.defaultView?.scrollY))
      .toBeGreaterThan(200);
  } finally {
    await stop?.();
    await service?.dispose();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
test("shares a live Explainer with Workspace members and revokes their open reader", async ({
  browser,
  page,
}) => {
  const site = await startAccountSite({ bindings: enabled });
  const memberContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  const memberPage = await memberContext.newPage();
  try {
    const { service, entry } = site;
    const d1 = await service.d1();
    const author = await createTestAccount(d1);
    const member = await createTestAccount(d1);
    const workspaceId = crypto.randomUUID();
    await seedWorkspaces(d1, author, [{ id: workspaceId, name: "Payments", key: "PAY" }]);
    await addWorkspaceMember(d1, workspaceId, member);
    const first = await publish(service, author.sessionToken, {
      title: "Retry contract",
      html: '<h1>Original retry contract</h1><div style="height:1000px"></div><p>Unique shared anchor</p>',
    });
    await signInAs(page, service, author.sessionToken);
    await signInAs(memberPage, service, member.sessionToken);
    const ownerUrl = new URL(entry);
    ownerUrl.searchParams.set("explainers", first.id);
    const memberUrl = new URL(entry);
    memberUrl.searchParams.set("workspaces", workspaceId);
    memberUrl.searchParams.set("tab", "explainers");
    await Promise.all([page.goto(ownerUrl.href), memberPage.goto(memberUrl.href)]);
    await expect(memberPage.getByText("No Explainers shared in this Workspace")).toBeVisible();
    await page.getByRole("button", { name: "Only you Share" }).click();
    const panel = page.getByRole("dialog", { name: "Share" });
    await expect(panel).toBeVisible();
    await captureSharing(page, "DeskExplainerShare", "private");
    await panel.getByRole("combobox", { name: "Workspace" }).selectOption(workspaceId);
    await panel.getByRole("switch", { name: "Share with Payments" }).click();
    await expect(page.getByRole("button", { name: "Payments Share" })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Copy link" })).toBeVisible();
    await captureSharing(page, "DeskExplainerShare", "workspace");

    await expect(memberPage.getByRole("link", { name: /Retry contract/ })).toBeVisible();
    await captureSharing(memberPage, "DeskExplainerList", "workspace");
    const personal = new URL(entry);
    personal.searchParams.set("explainers", "list");
    await memberPage.goto(personal.href);
    await expect(memberPage.getByRole("link", { name: /Retry contract/ })).toHaveCount(0);
    await memberPage.getByRole("tab", { name: "Shared with me" }).click();
    await expect(memberPage.getByRole("link", { name: /Retry contract/ })).toBeVisible();
    await captureSharing(memberPage, "DeskExplainerList", "shared");
    await memberPage.getByRole("textbox", { name: "Search titles and text" }).fill("shared anchor");
    await memberPage
      .getByRole("list", { name: "Search results" })
      .getByRole("link", { name: /Retry contract/ })
      .click();
    await expect
      .poll(() =>
        content(memberPage)
          .locator("body")
          .evaluate((node) => node.ownerDocument.defaultView?.scrollY),
      )
      .toBeGreaterThan(200);
    await expect(
      content(memberPage).getByRole("heading", { name: "Original retry contract" }),
    ).toBeVisible();
    await expect(memberPage.getByRole("button", { name: "More actions" })).toHaveCount(0);
    await expect(memberPage.getByText("Based on the server retry contract.")).toHaveCount(0);
    await captureSharing(memberPage, "DeskExplainerReader", "member");
    await publish(service, author.sessionToken, {
      id: first.id,
      title: "Retry contract",
      html: "<h1>Revised retry contract</h1>",
    });
    await expect(
      content(memberPage).getByRole("heading", { name: "Original retry contract" }),
    ).toBeVisible();
    await memberPage.getByRole("button", { name: /v2 is ready/ }).click();
    await expect(
      content(memberPage).getByRole("heading", { name: "Revised retry contract" }),
    ).toBeVisible();

    await panel.getByRole("switch", { name: "Share with Payments" }).click();
    await expect(panel.getByText("Members will lose access.", { exact: false })).toBeVisible();
    await captureSharing(page, "DeskExplainerShare", "stop-sharing");
    await panel.getByRole("button", { name: "Stop sharing" }).click();
    await expect(memberPage.getByRole("heading", { name: "No longer shared" })).toBeVisible();
    await expect(memberPage.locator('iframe[title="Explainer content"]')).toHaveCount(0);
    await memberPage.reload();
    await expect(memberPage.getByRole("heading", { name: "No longer shared" })).toBeVisible();
    await captureSharing(memberPage, "DeskExplainerWorkspace", "no-longer-shared");
    await expect(page.getByRole("button", { name: "Only you Share" })).toBeVisible();
  } finally {
    await memberContext.close();
    await site.dispose();
  }
});
