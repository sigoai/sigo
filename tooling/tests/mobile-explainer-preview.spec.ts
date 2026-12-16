import { expect, test } from "@playwright/test";

import {
  mobileExplainerDocument,
  mobileExplainerReviewDocument,
} from "../../contexts/explainers/src/mobile-reader-document.ts";
import { buildPublicReview } from "../../contexts/explainers/src/public-review-preview.ts";

test("keeps mobile Explainer content isolated while allowing reader navigation", async ({
  page,
}) => {
  const externalLinks: string[] = [];
  const networks: string[] = [];
  page.on("request", (request) => networks.push(request.url()));
  await page.exposeFunction("recordExternalLink", (url: string) => externalLinks.push(url));
  const authored = `<main><h1>Responsive fixture</h1>
    <p style="font-weight:700">Page with larger text</p>
    <a href="#chapter">Go to chapter</a>
    <a href="https://example.com/">External example</a>
    <div style="height:150vh"></div>
    <h2 id="chapter">Chapter</h2>
    <script>document.body.textContent="Unexpected authored script"</script>
    <img src="https://example.com/reader-test.png" alt="Remote image">
  </main>`;
  const document = mobileExplainerDocument(authored, undefined, 1.5);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    Object.defineProperty(window, "webkit", {
      value: {
        messageHandlers: {
          sigoExternalLink: { postMessage: Reflect.get(window, "recordExternalLink") },
          sigoReaderEvent: { postMessage: () => undefined },
        },
      },
      configurable: true,
    });
  });

  await page.setContent(document);
  const frame = page.frameLocator("iframe");
  await expect(frame.getByRole("heading", { name: "Responsive fixture" })).toBeVisible();
  await expect(frame.locator("p")).toHaveCSS("font-weight", "700");
  const readerInfo = await frame.locator("html").evaluate((node) => {
    const style = getComputedStyle(node);
    const canAdjust =
      CSS.supports("text-size-adjust", "150%") || CSS.supports("-webkit-text-size-adjust", "150%");
    return {
      declared: node.ownerDocument.querySelector<HTMLMetaElement>("meta[name=sigo-text-scale]")
        ?.content,
      canAdjust,
      scale:
        style.getPropertyValue("text-size-adjust") ||
        style.getPropertyValue("-webkit-text-size-adjust"),
      origin: self.origin,
    };
  });
  expect(readerInfo).toEqual({
    declared: "150",
    canAdjust: readerInfo.canAdjust,
    scale: readerInfo.canAdjust ? "150%" : "",
    origin: "null",
  });
  await frame.getByRole("link", { name: "Go to chapter" }).click();
  await expect(frame.getByRole("heading", { name: "Chapter" })).toBeInViewport();
  await frame.getByRole("link", { name: "External example" }).click();
  await expect.poll(() => externalLinks).toEqual(["https://example.com/"]);
  expect(networks).toEqual([]);
});

test("reports native reader selection with CJK text and ignores messages from unrelated windows", async ({
  page,
}) => {
  const events: unknown[] = [];
  await page.exposeFunction("recordSelection", (encoded: string) =>
    events.push(JSON.parse(encoded)),
  );
  await page.addInitScript(() => {
    Object.defineProperty(window, "webkit", {
      value: {
        messageHandlers: {
          sigoReaderEvent: { postMessage: Reflect.get(window, "recordSelection") },
        },
      },
      configurable: true,
    });
  });
  const html = "<p>甲<strong>中🌱文</strong>乙</p>";
  const document = mobileExplainerDocument(html, undefined, 1);
  await page.route("https://reader.example/", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: document }),
  );
  await page.goto("https://reader.example/");
  const text = page.frameLocator("iframe").locator("strong");
  await text.evaluate((node) => {
    const selection = getSelection();
    const range = node.ownerDocument.createRange();
    range.selectNodeContents(node.firstChild!);
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await expect
    .poll(() => events)
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "explainer-selection-page",
          page: [{ kind: "text", path: "/p[1]", text: "甲中🌱文乙" }],
        }),
        expect.objectContaining({
          kind: "explainer-selection",
          location: { kind: "text", path: "/p[1]", start: 1, end: 5 },
        }),
      ]),
    );
  await text.evaluate((node) => {
    const textNode = node.firstChild;
    if (!textNode) throw new Error("Missing passage");
    const selection = getSelection();
    const range = node.ownerDocument.createRange();
    range.setStart(textNode, 1);
    range.setEnd(textNode, 3);
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await expect
    .poll(() => events.at(-1))
    .toMatchObject({
      kind: "explainer-selection",
      location: { kind: "text", path: "/p[1]", start: 2, end: 4 },
    });
  await text.evaluate(() => getSelection()?.removeAllRanges());
  await expect.poll(() => events.at(-1)).toEqual({ kind: "explainer-selection-clear" });
  const before = events.length;
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        window.addEventListener("message", () => resolve(), { once: true });
        window.postMessage({ kind: "explainer-selection-clear" }, "*");
      }),
  );
  await expect.poll(() => events.length).toEqual(before);
});

test("reports the canonical public preview ready when the review has no findings", async ({
  page,
}) => {
  const review = buildPublicReview(
    {
      id: "796f6949-67ba-4608-af78-a7d0947d7449",
      title: "Fixture",
      version: 1,
      publishedAt: 1,
      bytes: 0,
      sourceNote: "",
      html: "<main><h1>Fixture</h1><p>架構中的文字</p></main>",
    },
    null,
    undefined,
  );
  expect(review.findings).toEqual([]);
  const events: unknown[] = [];
  await page.exposeFunction("recordReviewEvent", (encoded: string) =>
    events.push(JSON.parse(encoded)),
  );
  await page.evaluate(() => {
    Object.defineProperty(window, "webkit", {
      value: {
        messageHandlers: {
          sigoReaderEvent: { postMessage: Reflect.get(window, "recordReviewEvent") },
        },
      },
      configurable: true,
    });
  });
  await page.setContent(mobileExplainerReviewDocument(review.html, 1));
  await expect(page.frameLocator("iframe").getByText("架構中的文字")).toBeVisible();
  await expect.poll(() => events).toEqual([{ kind: "explainer-review-ready" }]);
});

test("navigates immutable public review findings and version differences inside the isolated mobile frame", async ({
  page,
}) => {
  const earlier = {
    id: "796f6949-67ba-4608-af78-a7d0947d7449",
    title: "Fixture",
    version: 2,
    publishedAt: 1,
    bytes: 0,
    sourceNote: "",
    html: "<p>Old copy</p>",
  };
  const review = buildPublicReview(
    {
      ...earlier,
      version: 3,
      html: "<details><summary>Details</summary><p>Email team@example.test about the change.</p></details>",
    },
    null,
    earlier,
  );
  const events: unknown[] = [];
  await page.exposeFunction("recordReviewEvent", (encoded: string) =>
    events.push(JSON.parse(encoded)),
  );
  await page.evaluate(() => {
    Object.defineProperty(window, "webkit", {
      value: {
        messageHandlers: {
          sigoReaderEvent: { postMessage: Reflect.get(window, "recordReviewEvent") },
        },
      },
      configurable: true,
    });
  });
  await page.setContent(mobileExplainerReviewDocument(review.html, 1));
  await expect.poll(() => events).toEqual([{ kind: "explainer-review-ready" }]);
  const preview = page.frameLocator("iframe");
  await expect(preview.getByText("Email team@example.test about the change.")).toBeVisible();
  const finding = preview.locator("[data-sigo-finding]").first();
  await expect(finding).toBeVisible();
  await page.evaluate(() => {
    Reflect.get(
      window,
      "sigoReaderCommand",
    )(JSON.stringify({ kind: "explainer-review-finding", id: 1 }));
  });
  await expect(finding).toHaveAttribute("data-sigo-finding-current", "");
  if (!review.comparison) throw new Error("Missing comparison");
  await page.setContent(mobileExplainerReviewDocument(review.comparison.html, 1));
  await expect
    .poll(() => events)
    .toEqual([{ kind: "explainer-review-ready" }, { kind: "explainer-review-ready" }]);
  const comparison = page.frameLocator("iframe");
  const edited = comparison.locator('[data-sigo-change-kind="modified"]');
  await expect(edited).toContainText("Email team@example.test about the change.");
  await expect(edited).toHaveAttribute("data-sigo-change", "1");
  await expect(comparison.locator('[data-sigo-change-kind="added"]')).toContainText("Details");
});
