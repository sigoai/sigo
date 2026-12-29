import { loadavg } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

import { expect, test } from "@playwright/test";

import { createDocumentId } from "../../contexts/documents/src/contract.ts";
import { requirePerfLane } from "./perf-lane.ts";
import { startProjectAcceptance } from "./project-acceptance-fixture.ts";

test("scrolls and types with 200 open Document threads @perf", async ({ browser }) => {
  requirePerfLane(true);
  test.setTimeout(300_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const send = (type: string, payload: object) =>
      fixture.client.mutate({ type, payload, mutationId: crypto.randomUUID() });
    const id = createDocumentId(Date.now());
    await send("documents.create", { id, title: "Runbook" });
    const page = await fixture.openOwner();
    await page.getByRole("tab", { name: "Documents", exact: true }).click();
    const body = page.getByRole("textbox", { name: "Document body" });
    await body.click();
    const count = 200;
    const quotes = Array.from({ length: count }, (_, i) => "Step " + i);
    await page.keyboard.insertText(quotes.join("\n"));
    const paragraphs = body.locator("p[data-blockid]");
    await expect(paragraphs).toHaveCount(count);
    const ids = await paragraphs.evaluateAll((nodes) =>
      nodes.map((n) => n.getAttribute("data-blockid")),
    );
    const documentUrl = page.url();
    await page.goto("about:blank");
    for (const [i, blockId] of ids.entries()) {
      // The public Workspace API allows 120 requests per minute, including setup.
      if (i === 100) await delay(61_000);
      await send("comments.post", {
        id: "question-" + i,
        subject: { kind: "document", id },
        body: "Check the trace for " + i,
        anchor: {
          start: "AAEA",
          end: "AAEB",
          blockId,
          quote: quotes[i],
          generation: 1,
          state: "anchored",
        },
      });
    }
    await page.goto(documentUrl);
    const toggle = page.getByRole("button", { name: "Comments, 200 open" });
    await expect(toggle).toBeVisible({ timeout: 30000 });
    if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
    const comments = page.getByRole("complementary", { name: "Comments" });
    const cards = comments.locator("[data-card]");
    const first = comments.locator('[data-card="question-0"]');
    await expect(first).toContainText("Check the trace for 0", { timeout: 30000 });
    await expect.poll(() => cards.count()).toBeLessThan(count);
    await expect(body.locator('[role="mark"]')).toHaveCount(count);
    const frames = await comments.evaluate(async (rail) => {
      let parent = rail.parentElement;
      while (
        parent &&
        !(
          parent.scrollHeight > parent.clientHeight &&
          /auto|scroll/.test(getComputedStyle(parent).overflowY)
        )
      )
        parent = parent.parentElement;
      if (!parent) throw Error("Document has no scroll container");
      const times: number[] = [];
      let last = await new Promise<number>(requestAnimationFrame);
      for (let i = 0; i < 120; i++) {
        parent.scrollTop += 100;
        const now = await new Promise<number>(requestAnimationFrame);
        times.push(now - last);
        last = now;
      }
      return { distance: parent.scrollTop, times };
    });
    await expect(first).toHaveCount(0);
    await expect.poll(() => cards.count()).toBeGreaterThan(0);
    await expect.poll(() => cards.count()).toBeLessThan(count);
    const mounted = await cards.first().getAttribute("data-card");
    if (!mounted) throw Error("Missing thread after scrolling");
    const selected = comments.locator(`[data-card="${mounted}"]`);
    await selected.locator(".sigo-rich-text").click();
    await expect(selected).toHaveAttribute("aria-current", "true");
    await expect(body.locator(`[data-document-thread="${mounted}"]`)).toBeInViewport();
    await expect(body.locator('[role="mark"]')).toHaveCount(count);
    await paragraphs.first().click();
    await page.keyboard.press("Home");
    // Measure from the keystroke inside Chromium. Driver round trips can outlast a frame.
    const samples = await body.evaluateHandle((node) => {
      const durations: number[] = [];
      node.addEventListener(
        "keydown",
        (event) => {
          requestAnimationFrame(() => durations.push(performance.now() - event.timeStamp));
        },
        { capture: true },
      );
      return durations;
    });
    const input = "Review the release notes ";
    await page.keyboard.type(input, { delay: 50 });
    await expect(paragraphs.first()).toContainText(input.trim());
    await expect.poll(() => samples.evaluate((values) => values.length)).toBe(input.length);
    const keys = await samples.jsonValue();
    await samples.dispose();
    const p95 = (values: number[]) =>
      Math.round(values.toSorted((a, b) => a - b)[Math.floor(values.length * 0.95)] ?? Infinity);
    console.log({
      distance: frames.distance,
      frameP95: p95(frames.times),
      keyP95: p95(keys),
      load: loadavg(),
    });
    expect(frames.distance).toBeGreaterThan(10000);
    // Use the Task discussion scrolling target and decision 0124 first-paint ceiling.
    expect.soft(p95(frames.times)).toBeLessThanOrEqual(34);
    expect.soft(p95(keys)).toBeLessThanOrEqual(100);
  } finally {
    await fixture.dispose();
  }
});
