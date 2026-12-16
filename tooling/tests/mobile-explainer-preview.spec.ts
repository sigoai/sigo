import { expect, test } from "@playwright/test";

test("keeps mobile Explainer content isolated while allowing reader navigation", async ({
  page,
}) => {
  const { mobileExplainerDocument } =
    await import("../../apps/mobile/src/explainers/explainer-document.ts");
  const externalLinks: string[] = [];
  const networks: string[] = [];
  page.on("request", (request) => networks.push(request.url()));
  await page.exposeFunction("recordExternalLink", (url: string) => externalLinks.push(url));
  const authored = `<main><h1>Responsive fixture</h1>
    <p style="font-weight:700;padding-bottom:150vh">Page with larger text</p>
    <a href="#chapter">Go to chapter</a>
    <a href="https://example.com/">External example</a>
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
  await expect(frame.locator("html")).toHaveCSS("-webkit-text-size-adjust", "150%");
  expect(await frame.locator("html").evaluate(() => self.origin)).toBe("null");
  await frame.getByRole("link", { name: "Go to chapter" }).click();
  await expect(frame.getByRole("heading", { name: "Chapter" })).toBeInViewport();
  await frame.getByRole("link", { name: "External example" }).click();
  expect(externalLinks).toEqual(["https://example.com/"]);
  expect(networks).toEqual([]);
});
