import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { signInAs, startAccountSite, startAccountWebHost } from "./account-fixture.ts";
import { seedSinglePaneSpace } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { withComputers } from "./remote-computer-fixture.ts";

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
    await page.getByRole("link", { name: "Explainers", exact: true }).click();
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
        const computer = page.locator(`a[href^="/computers/${id}"]`).first();
        await computer.click();
        await expect(page.locator('[data-scene-space="probe-space"]').first()).toBeVisible({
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
        const discussion = page.getByRole("button", { name: "Discussion, 1 follow-ups" });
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
