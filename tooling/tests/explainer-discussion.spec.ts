import { createPublicKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { signEnvRequest } from "../../apps/server/test/cloud-environment-helpers.ts";
import { createEnvironment, link } from "../../apps/server/test/environments.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { addWorkspaceMember, seedWorkspaces } from "../../apps/server/test/workspaces.ts";
import {
  followUpHash,
  followUpSigningBytes,
  normalizeFollowUpSignature,
  type FollowUpIntent,
} from "../../contexts/explainers/src/contract.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { startAccountWebHost } from "./account-web-host.ts";
import { seedSinglePaneSpace } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { withComputers } from "./remote-computer-fixture.ts";
import { openMyExplainers, openPlace } from "./web-shell-page.ts";

const pageHtml = `<!doctype html><style>main { max-width: 44rem; margin: 3rem auto } rect { fill: teal }</style><main>
  <h1>How changes arrive</h1><p>Changes are <strong>recorded</strong> in sequence.</p>
  <figure><h2>Storage layout</h2><svg aria-label="Cache topology" width="250" height="80"><rect id="cache" aria-label="Cache" width="120" height="65"/></svg><figcaption>Write path</figcaption></figure>
  <script>parent.postMessage({ kind: "explainer-submit", question: "Forged" }, "*");</script></main>`;

const axeSource = readFileSync(
  createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
  "utf8",
);

async function expectAccessible(page: Page, selector: string) {
  await page.evaluate(axeSource);
  const violations = await page.evaluate(async (include) => {
    const { axe } = window as unknown as {
      axe: {
        run(
          context: { include: string[] },
          options: unknown,
        ): Promise<{ violations: { id: string }[] }>;
      };
    };
    const result = await axe.run(
      { include: [include] },
      {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      },
    );
    return result.violations.map(({ id }) => id);
  }, selector);
  expect(violations).toEqual([]);
}

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

test("opens the selection and composer over the static frame, and only the discussion button opens the rail", async ({
  page,
}) => {
  const site = await startAccountSite({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  try {
    const account = await createTestAccount(await site.service.d1());
    const auth = { Authorization: `Bearer ${account.sessionToken}` };
    const published = await site.service.fetch("/v1/explainers", {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "How changes arrive",
        html: pageHtml,
        sourceNote: "Based on the synchronization contract.",
      }),
    });
    expect(published.status).toBe(201);
    const { id } = z.object({ id: z.uuid() }).parse(await published.json());
    await signInAs(page, site.service, account.sessionToken);
    await page.goto(site.entry);
    await openMyExplainers(page);
    await page.getByRole("link", { name: /How changes arrive/ }).click();
    const frameElement = page.locator('iframe[title="Explainer content"]');
    const frame = page.frameLocator('iframe[title="Explainer content"]');
    const strong = frame.locator("strong");
    await expect(strong).toBeVisible();
    const original = await frameElement.boundingBox();
    await strong.dblclick();
    const selection = page.getByRole("toolbar", { name: "Selection" });
    await expect(selection).toBeVisible();
    await expectAccessible(page, '[role="toolbar"][aria-label="Selection"]');
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await recordDesignShot(page, {
        board: "DeskExplainerDiscussion",
        state: { view: "select-text" },
        theme,
      });
    }
    await expect(page.getByRole("complementary", { name: "Discussion" })).toHaveCount(0);
    expect(await frameElement.boundingBox()).toEqual(original);
    await selection.getByRole("button", { name: "Ask" }).click();
    const composer = page.getByRole("dialog", { name: "Ask a follow-up" });
    await expect(composer.getByRole("textbox", { name: "Your question" })).toBeFocused();
    await expect(composer.getByText("Only you")).toBeVisible();
    await expectAccessible(page, '[role="dialog"][aria-label="Ask a follow-up"]');
    await composer
      .getByRole("textbox", { name: "Your question" })
      .fill("Can a cursor skip any changes?");
    await expect(composer.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(await frameElement.boundingBox()).toEqual(original);
    await strong.evaluate((element) =>
      element.ownerDocument.defaultView?.parent.postMessage(
        { kind: "explainer-submit", question: "Forged" },
        "*",
      ),
    );
    await page.keyboard.press("Escape");
    await expect(composer).toHaveCount(0);
    await frame.locator("rect").click();
    await expect(selection.getByRole("button", { name: "Ask" })).toBeVisible();
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await recordDesignShot(page, {
        board: "DeskExplainerDiscussion",
        state: { view: "select-diagram" },
        theme,
      });
    }
    await page.getByRole("button", { name: "Discussion, 0 follow-ups" }).click();
    const rail = page.getByRole("complementary", { name: "Discussion" });
    await expect(rail.getByText("Select text or a diagram to ask a question.")).toBeVisible();
    await expectAccessible(page, 'aside[aria-label="Discussion"]');
    expect((await frameElement.boundingBox())?.width ?? 0).toBeLessThan(original?.width ?? 0);
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await recordDesignShot(page, {
        board: "DeskExplainerDiscussion",
        state: { view: "empty" },
        theme,
      });
    }
    const queued = await site.service.fetch(`/v1/explainers/${id}/follow-ups`, { headers: auth });
    expect(await queued.json()).toEqual({ items: [] });
  } finally {
    await site.dispose();
  }
});

test("a Trusted device can queue for an offline Computer and reopen the saved question", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const web = startAccountWebHost();
  try {
    const webOrigin = await web.ready;
    await withComputers(
      async (fixture) => {
        const { service, id } = fixture;
        await seedSinglePaneSpace(fixture.destinationSocket);
        const catalog = new URL("/", webOrigin);
        catalog.searchParams.set("service", service.origin.origin);
        const publish = (html: string, explainerId?: string) =>
          service.fetch("/v1/explainers", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${fixture.browserAccountSession}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              id: explainerId,
              title: "How changes arrive",
              html,
              sourceNote: "Based on the synchronization contract.",
            }),
          });
        const published = await publish(pageHtml);
        expect(published.status).toBe(201);
        const explainer = z.object({ id: z.uuid() }).parse(await published.json());
        await signInAs(page, service, fixture.browserAccountSession);
        await page.goto(catalog.href);
        await openPlace(page, "Terminals");
        const computer = page.locator(`a[href^="/computers/${id}"]`).first();
        await computer.click();
        await expect(
          page.locator('[data-slot="computer-surface"][data-connected="true"]'),
        ).toBeVisible({
          timeout: 30_000,
        });
        const explainerUrl = new URL(catalog);
        explainerUrl.searchParams.set("explainers", explainer.id);
        const fresh = await browser.newContext();
        try {
          const otherDevice = await fresh.newPage();
          await signInAs(otherDevice, service, fixture.browserAccountSession);
          await otherDevice.goto(explainerUrl.href);
          await otherDevice
            .frameLocator('iframe[title="Explainer content"]')
            .locator("strong")
            .dblclick();
          await otherDevice.getByRole("button", { name: "Ask", exact: true }).click();
          await otherDevice.getByRole("combobox", { name: "Answering computer" }).selectOption(id);
          await otherDevice
            .getByRole("textbox", { name: "Your question" })
            .fill("An untrusted question");
          await expect(otherDevice.getByText(/This device is not trusted/)).toBeVisible();
          await expect(
            otherDevice.getByRole("button", { name: "Send", exact: true }),
          ).toBeDisabled();
        } finally {
          await fresh.close();
        }
        await page.goto(explainerUrl.href);
        const content = page.frameLocator('iframe[title="Explainer content"]');
        await content.locator("strong").dblclick();
        await page.getByRole("button", { name: "Ask", exact: true }).click();
        const picker = page.getByRole("combobox", { name: "Answering computer" });
        await picker.selectOption(id);
        const text = page.getByRole("textbox", { name: "Your question" });
        await text.fill("Can a cursor skip any changes?");
        const send = page.getByRole("button", { name: "Send", exact: true });
        await expect(send).toBeEnabled({ timeout: 25_000 });
        await fixture.stopDestination();
        await expect(page.getByText(/is offline\. Your question will wait here/)).toBeVisible({
          timeout: 30_000,
        });
        await send.click();
        await expect(text).toHaveCount(0);
        const discussion = page.getByRole("button", { name: "Discussion, 1 follow-up" });
        await expect(discussion).toHaveAttribute("aria-expanded", "false");
        await page.reload();
        await discussion.click();
        const rail = page.getByRole("complementary", { name: "Discussion" });
        await expect(rail.getByText("Can a cursor skip any changes?")).toBeVisible();
        await expect(rail.getByText(/Waiting for/)).toBeVisible();
        await expect
          .poll(() =>
            content
              .locator("body")
              .evaluate(
                (body) =>
                  body.ownerDocument.defaultView?.CSS.highlights.get("sigo-follow-up")?.size,
              ),
          )
          .toBe(1);
        for (const theme of ["light", "dark"] as const) {
          await page.emulateMedia({ colorScheme: theme });
          await recordDesignShot(page, {
            board: "DeskExplainerDiscussion",
            state: { view: "waiting" },
            theme,
          });
        }
        const revised = await publish(
          pageHtml.replace(
            "<h1>How changes arrive</h1>",
            "<h1>How changes arrive</h1><p>New intro.</p>",
          ),
          explainer.id,
        );
        expect(revised.status).toBe(201);
        await page.getByRole("button", { name: "Show", exact: true }).click();
        await expect(content.getByText("New intro.")).toBeVisible();
        await expect
          .poll(() =>
            content.locator("body").evaluate((body) => {
              const highlight =
                body.ownerDocument.defaultView?.CSS.highlights.get("sigo-follow-up");
              return [...(highlight?.values() ?? [])].map((range) => range.toString());
            }),
          )
          .toEqual(["recorded"]);
        const removed = await publish(
          pageHtml.replace("<strong>recorded</strong>", "<strong>stored</strong>"),
          explainer.id,
        );
        expect(removed.status).toBe(201);
        await page.getByRole("button", { name: "Show", exact: true }).click();
        await expect(content.getByText("stored", { exact: true })).toBeVisible();
        await expect(rail.locator("s").getByText("recorded")).toBeVisible();
        await expect(rail.getByText("From v1")).toBeVisible();
        await rail.getByRole("button", { name: "Withdraw" }).click();
        await expect(rail.getByText("Withdrawn")).toBeVisible();
      },
      {
        webOrigin,
        bindings: { SIGO_EXPLAINERS_ENABLED: "true" },
        destinationRequiresApproval: false,
      },
    );
  } finally {
    await web.dispose();
  }
});

test("shows the new agent answer and opens the exact resulting version", async ({ page }) => {
  const site = await startAccountSite({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  try {
    const { service } = site;
    const owner = await createTestAccount(await service.d1());
    const environment = createEnvironment();
    expect((await link(service, owner, environment, "Studio Mac")).status).toBe(200);
    const sourceNote = "Based on the synchronization contract.";
    const base = "/v1/explainers";
    async function post(path: string, value: unknown, fromEnvironment = false) {
      const body = JSON.stringify(value);
      const authorization = fromEnvironment
        ? signEnvRequest(environment, "POST", path, body)
        : `Bearer ${owner.sessionToken}`;
      return service.fetch(path, {
        method: "POST",
        headers: { Authorization: authorization, "Content-Type": "application/json" },
        body,
      });
    }
    const title = "Follow-up receipt";
    const initial = await post(base, { title, html: pageHtml, sourceNote });
    expect(initial.status).toBe(201);
    const { id } = z.object({ id: z.uuid() }).parse(await initial.json());
    const followUpId = crypto.randomUUID();
    const intent: FollowUpIntent = {
      id,
      followUpId,
      environmentId: environment.id,
      revision: 1,
      version: 1,
      htmlDigest: await followUpHash(pageHtml),
      sourceNoteDigest: await followUpHash(sourceNote),
      anchor: {
        kind: "text",
        path: "/main[1]/p[1]",
        quote: "recorded",
        prefix: "Changes are ",
        suffix: " in sequence.",
        uniqueAtCapture: true,
        start: 12,
        end: 20,
      },
      question: "What happens if the agent reconnects?",
    };
    const signature = sign("sha256", followUpSigningBytes(owner.accountId, intent), {
      key: environment.signingKey,
      dsaEncoding: "ieee-p1363",
    });
    expect(
      (
        await post(`${base}/${id}/follow-ups`, {
          ...intent,
          publicKey: createPublicKey(environment.signingKey).export({ format: "jwk" }),
          signature: normalizeFollowUpSignature(new Uint8Array(signature).buffer),
        })
      ).status,
    ).toBe(201);
    const attempt = crypto.randomUUID();
    const delivery = `${base}/delivery/${environment.id}`;
    const claim = { id, followUpId, revision: 1, attempt };
    expect((await post(`${delivery}/claim`, claim, true)).status).toBe(200);
    const answer = "The agent reads from its last saved cursor.";
    expect(
      (await post(`${delivery}/outcome`, { ...claim, state: "answered", answer }, true)).status,
    ).toBe(200);
    const html = pageHtml.replace("</main>", "<p>Resume from the last saved cursor.</p></main>");
    expect((await post(base, { id, publishId: attempt, title, html, sourceNote })).status).toBe(
      201,
    );
    expect(
      (await post(`${delivery}/outcome`, { ...claim, state: "revision", version: 2 }, true)).status,
    ).toBe(200);
    expect((await post(base, { id, title, html: pageHtml, sourceNote })).status).toBe(201);

    const listed = await service.fetch(`${base}/${id}/follow-ups`, {
      headers: { Authorization: `Bearer ${owner.sessionToken}` },
    });
    expect(await listed.json()).toMatchObject({ items: [{ followUpId, publishedVersion: 2 }] });
    await signInAs(page, service, owner.sessionToken);
    await page.goto(site.entry);
    await openMyExplainers(page);
    await page.getByRole("link", { name: /Follow-up receipt/ }).click();
    await page.getByRole("button", { name: "Discussion, 1 follow-up" }).click();
    const rail = page.getByRole("complementary", { name: "Discussion" });
    await expect(rail.getByText(intent.question)).toBeVisible();
    await expect(rail.getByText("New agent", { exact: true })).toBeVisible();
    await expect(rail.getByText(answer)).toBeVisible();
    await rail.getByRole("button", { name: "See it in v2" }).click();
    await expect(
      page
        .frameLocator('iframe[title="Explainer content"]')
        .getByText("Resume from the last saved cursor."),
    ).toBeVisible();
  } finally {
    await site.dispose();
  }
});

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
  return z.object({ id: z.uuid() }).parse(await response.json());
}

async function captureCommentState(page: Page, view: string) {
  if (!process.env.SIGO_DESIGN_SHOTS) return;
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveClass(
      theme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b).*$/,
    );
    await recordDesignShot(page, { board: "DeskExplainerDiscussion", state: { view }, theme });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test("shares discussion live with a Guest and retains the quote after the selection is removed", async ({
  browser,
  page,
}) => {
  const site = await startAccountSite({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const guestContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  const guestPage = await guestContext.newPage();
  try {
    const { service, entry } = site;
    const d1 = await service.d1();
    const [author, guest] = await Promise.all([createTestAccount(d1), createTestAccount(d1)]);
    const workspaceId = crypto.randomUUID();
    await seedWorkspaces(d1, author, [{ id: workspaceId, name: "Payments", key: "PAY" }]);
    await addWorkspaceMember(d1, workspaceId, guest, { role: "guest" });
    const first = await publish(service, author.sessionToken, {
      title: "Payment retry",
      html: "<h1>Payment retry</h1><p>Requests use a <strong>deduplication</strong> key.</p>",
    });
    const auth = {
      Authorization: `Bearer ${author.sessionToken}`,
      "Content-Type": "application/json",
    };
    const sharePath = `/v1/explainers/${first.id}/share`;
    const share = await service.fetch(sharePath, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ workspaceId }),
    });
    expect(share.status).toBe(200);
    await signInAs(page, service, author.sessionToken);
    await signInAs(guestPage, service, guest.sessionToken);
    const ownerUrl = new URL(entry);
    ownerUrl.searchParams.set("explainers", first.id);
    const guestUrl = new URL(entry);
    guestUrl.searchParams.set("workspaces", workspaceId);
    guestUrl.searchParams.set("tab", "explainers");
    await Promise.all([page.goto(ownerUrl.href), guestPage.goto(guestUrl.href)]);
    await guestPage.getByRole("link", { name: /Payment retry/ }).click();
    await expect(guestPage.getByRole("button", { name: "Discussion, 0 comments" })).toBeVisible();
    await page.getByRole("button", { name: "Discussion, 0 threads" }).click();
    await page.getByRole("tab", { name: "Comments 0" }).click();
    const frame = guestPage.locator('iframe[title="Explainer content"]');
    const bounds = await frame.boundingBox();
    await guestPage
      .frameLocator('iframe[title="Explainer content"]')
      .getByText("deduplication")
      .dblclick();
    const tools = guestPage.getByRole("toolbar", { name: "Selection" });
    await expect(tools.getByRole("button", { name: "Ask" })).toHaveCount(0);
    await captureCommentState(guestPage, "select-guest");
    await tools.getByRole("button", { name: "Comment" }).click();
    const composer = guestPage.getByRole("form", { name: "Write a comment" });
    await expect(composer.getByText("Payments can read this")).toBeVisible();
    await composer.getByRole("textbox", { name: "Comment" }).fill("Do retries reuse the same key?");
    await captureCommentState(guestPage, "comment");
    expect(await frame.boundingBox()).toEqual(bounds);
    await expect(guestPage.getByRole("complementary", { name: "Discussion" })).toHaveCount(0);
    await composer.getByRole("button", { name: "Post comment" }).click();
    const ownerRail = page.getByRole("complementary", { name: "Discussion" });
    await expect(ownerRail.getByText("Do retries reuse the same key?")).toBeVisible();
    await captureCommentState(page, "comments");
    await ownerRail.getByRole("textbox", { name: "Reply" }).fill("Yes, during the retry window.");
    await ownerRail.getByRole("button", { name: "Send reply" }).click();
    await guestPage.getByRole("button", { name: "Discussion, 1 comment" }).click();
    const guestRail = guestPage.getByRole("complementary", { name: "Discussion" });
    await expect(guestRail.getByRole("tab", { name: /Follow-ups/ })).toHaveCount(0);
    await expect(guestRail.getByText("Yes, during the retry window.")).toBeVisible();
    await captureCommentState(guestPage, "comment-thread");
    await publish(service, author.sessionToken, {
      id: first.id,
      title: "Payment retry",
      html: "<h1>New retry policy</h1>",
    });
    await guestPage.getByRole("button", { name: /v2 is ready/ }).click();
    await expect(guestRail.getByText("From v1")).toBeVisible();
    await expect(guestRail.getByText("deduplication")).toHaveCSS(
      "text-decoration-line",
      "line-through",
    );
    await guestRail.getByRole("button", { name: "Resolve" }).click();
    await expect(ownerRail.getByText("1 resolved")).toBeVisible();
    const unshare = await service.fetch(sharePath, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ workspaceId: null }),
    });
    expect(unshare.status).toBe(200);
    await expect(guestPage.getByRole("heading", { name: "No longer shared" })).toBeVisible();
    await expect(guestRail).toHaveCount(0);
  } finally {
    await guestContext.close();
    await site.dispose();
  }
});
