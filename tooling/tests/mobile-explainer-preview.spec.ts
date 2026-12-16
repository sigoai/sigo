import { expect, test } from "@playwright/test";

import { mobileExplainerDocument } from "../../contexts/explainers/src/mobile-reader-document.ts";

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
  await page.setContent(document);
  await page.evaluate(() => {
    Object.defineProperty(window, "webkit", {
      value: {
        messageHandlers: {
          sigoExternalLink: { postMessage: Reflect.get(window, "recordExternalLink") },
        },
      },
      configurable: true,
    });
  });

  const frame = page.frameLocator("iframe");
  await expect(frame.getByRole("heading", { name: "Responsive fixture" })).toBeVisible();
  await expect(frame.locator("p")).toHaveCSS("font-weight", "700");
  const readerInfo = await frame.locator("html").evaluate((node) => ({
    scale: getComputedStyle(node).webkitTextSizeAdjust,
    origin: self.origin,
  }));
  expect(readerInfo).toEqual({ scale: "150%", origin: "null" });
  await frame.getByRole("link", { name: "Go to chapter" }).click();
  await expect(frame.getByRole("heading", { name: "Chapter" })).toBeInViewport();
  await frame.getByRole("link", { name: "External example" }).click();
  await expect.poll(() => externalLinks).toEqual(["https://example.com/"]);
  expect(networks).toEqual([]);
});
