import puppeteer, { type Browser, type Page } from "@cloudflare/puppeteer";
import type { ExplainerRenderer } from "@sigo/explainers/server";

type BrowserBinding = Parameters<typeof puppeteer.launch>[0];
const CAPTURE_TIMEOUT = 12_000;

async function capture(page: Page, source: string, width: number, height: number) {
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  const escaped = source.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  await page.setContent(
    "<style>body{margin:0}iframe{display:block;width:100vw;height:100vh;border:0}</style>" +
      `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escaped}"></iframe>`,
    { timeout: CAPTURE_TIMEOUT },
  );
  const iframe = await page.waitForSelector("iframe", { timeout: CAPTURE_TIMEOUT });
  const frame = await iframe?.contentFrame();
  if (!frame) throw new Error("Explainer preview frame is unavailable");
  await frame.waitForSelector("meta[name=sigo-position]", { timeout: CAPTURE_TIMEOUT });
  const metrics = await frame.evaluate<
    [],
    () => { text: string; overflow: boolean }
  >(`(async () => {
    if (document.readyState !== "complete") {
      await new Promise((resolve) => addEventListener("load", () => resolve(), { once: true }));
    }
    await document.fonts.ready;
    return {
      text: document.body.innerText.slice(0, 256 * 1024),
      overflow: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) > innerWidth + 1,
    };
  })()`);
  const png = await page.screenshot({ type: "png", fullPage: false });
  return { ...metrics, png: new Uint8Array(png).buffer };
}

export function createExplainerBrowserRenderer(binding: BrowserBinding): ExplainerRenderer {
  return async (source) => {
    let browser: Browser | undefined;
    let expired = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const captureBoth = async () => {
      const session = await puppeteer.launch(binding, { guardrails: { allowedDomains: [] } });
      if (expired) {
        await session.close();
        throw new Error("Explainer preview expired");
      }
      browser = session;
      const page = await session.newPage();
      const desktop = await capture(page, source, 1280, 720);
      const phone = await capture(page, source, 390, 700);
      return {
        desktop: desktop.png,
        phone: phone.png,
        text: desktop.text,
        overflow: phone.overflow,
      };
    };
    try {
      return await Promise.race([
        captureBoth(),
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => {
            expired = true;
            reject(new Error("Explainer preview exceeded its time limit"));
          }, CAPTURE_TIMEOUT);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
      if (browser) {
        // The session has a finite Cloudflare idle limit if the close command fails.
        void browser.close().catch(() => undefined);
      }
    }
  };
}
