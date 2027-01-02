import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { startAccountWebHost } from "./account-web-host.ts";

const site = "https://sigo.sh/";
test.describe.configure({ mode: "default" });
let host: ReturnType<typeof startAccountWebHost>;
test.beforeAll(async () => {
  host = startAccountWebHost({ build: "dist-official" });
  await host.ready;
});
test.afterAll(async () => host.dispose());
test.beforeEach(async ({ page }) => {
  const origin = await host.ready;
  await page.route("https://api.sigo.sh/**", (route) => route.abort());
  await page.route("https://sigo.sh/**", async (route) => {
    const url = new URL(route.request().url());
    const response = await route.fetch({ url: new URL(url.pathname + url.search, origin).href });
    await route.fulfill({ response });
  });
});

// A page may still be loading files when its test is over.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

test.describe("Without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test("Official home has static copy", async ({ page }) => {
    await page.goto(site);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(
      page.getByText("Real terminals on your own computers. Answer from your phone."),
    ).toBeVisible();
    await expect(page.locator(".wh-sky")).toHaveCSS("mask-image", /sky\.svg/);
    await expect(page.locator(".wh-pause")).toBeHidden();
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
      "content",
      site + "home/share.png",
    );
  });
});

for (const [visitor, userAgent, width, buttons, note] of [
  ["mac", "Macintosh", 1440, ["Download for Mac"], "For Mac with Apple Silicon"],
  [
    "other",
    "Windows NT",
    1440,
    ["Add a Linux computer", "Open in browser"],
    "Sigo Desktop is for Mac with Apple Silicon",
  ],
  ["ios", "iPhone", 390, ["Get Sigo for iPhone"], "open sigo.sh on your Mac"],
  ["android", "Android", 390, ["Get Sigo for Android"], "open sigo.sh on your Mac"],
] as const) {
  test.describe(visitor, () => {
    test.use({ userAgent, viewport: { width, height: 900 }, deviceScaleFactor: 2 });
    test("Official home by visitor", async ({ page }) => {
      const scripts: string[] = [];
      page.on("request", (request) => {
        if (request.resourceType() === "script" || /\.wasm|\/assets\//.test(request.url()))
          scripts.push(request.url());
      });
      await page.goto(site);
      await expect(page.locator(".wh-btn:visible")).toHaveCount(1);
      await expect(page.locator(".wh-cta > a:visible")).toHaveText(buttons);
      await expect(page.locator(".wh-note:visible")).toContainText(note);
      await expect(page.locator(".wh-btn:visible")).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
      const controls = page.locator("a:visible, button:visible");
      for (const control of await controls.all()) {
        await page.keyboard.press("Tab");
        await expect(control).toBeFocused();
      }
      expect(scripts).toEqual([
        site + "appearance-boot.js",
        expect.stringMatching(/\/home\/entry-[0-9a-f]{10}\.js$/),
      ]);
      await page.addInitScript({
        path: createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
      });
      for (const colorScheme of ["dark", "light"] as const) {
        await page.emulateMedia({ colorScheme });
        await page.reload({ waitUntil: "networkidle" });
        await page.evaluate(() => document.fonts.ready);
        const out = process.env.SIGO_EVIDENCE_DIR;
        if (out)
          await page.screenshot({
            path: join(out, visitor + "." + colorScheme + ".png"),
            fullPage: true,
          });
        const violations = await page.evaluate(async () => {
          const result = await (window as unknown as { axe: typeof import("axe-core") }).axe.run(
            document,
            { runOnly: ["wcag2a", "wcag2aa", "wcag21aa"] },
          );
          return result.violations.map((v) => [v.id, v.nodes.map((n) => n.target)]);
        });
        expect.soft(violations).toEqual([]);
      }
      for (const w of [320, 600, 768, 1024, 1200, 2560]) {
        await page.setViewportSize({ width: w, height: 800 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(w);
      }
    });
  });
}
test("The picture fits in one screen, and a phone shows only the phone", async ({ page }) => {
  await page.goto(site);
  const stage = page.locator(".wh-stage");
  const workbench = page.getByRole("img", { name: /^The Sigo workbench/ });
  const phone = page.getByRole("img", { name: /^The same question in Sigo on a phone/ });
  for (const [width, height, both] of [
    [1920, 1080, true],
    [1440, 780, true],
    [1024, 768, true],
    [390, 664, false],
    [320, 568, false],
  ] as const) {
    await page.setViewportSize({ width, height });
    await stage.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await expect(stage).toBeInViewport({ ratio: 1 });
    await expect(phone).toBeVisible();
    await expect(workbench).toBeVisible({ visible: both });
  }
});
test("The ordinary and Desktop builds exclude the official home", () => {
  for (const dir of ["dist", "dist-desktop"]) {
    const root = new URL("../../apps/web/" + dir + "/", import.meta.url);
    if (dir === "dist-desktop" && !existsSync(root)) continue;
    expect(existsSync(new URL("home", root))).toBe(false);
    expect(readFileSync(new URL("index.html", root), "utf8")).not.toContain("/home/entry");
  }
});
for (const signedIn of [true, false]) {
  test(
    signedIn
      ? "The account session opens first use without a home flash"
      : "Expired credentials return to sign-in once",
    async ({ page }) => {
      await page.addInitScript(() => {
        localStorage.setItem("sigo-account:https://api.sigo.sh", "test-token");
        function sample() {
          if (document.querySelector(".wh")?.getClientRects().length)
            sessionStorage.setItem("flashed", "yes");
          requestAnimationFrame(sample);
        }
        sample();
      });
      let reads = 0;
      await page.route("**/api/auth/get-session", async (route) => {
        reads++;
        await route.fulfill({
          json: signedIn
            ? {
                user: { id: "a", name: "Ada", email: "ada@example.com" },
                session: { expiresAt: "2099-01-01" },
              }
            : null,
        });
      });
      await page.route("**/v1/account/environments", (route) =>
        route.fulfill({ json: { quota: 3, environments: [] } }),
      );
      await page.route("**/v1/workspaces", (route) => route.fulfill({ json: [] }));
      await page.goto(site);
      if (signedIn) {
        await expect(page.getByRole("heading", { name: "Put your agents to work" })).toBeVisible();
        await expect(page.getByRole("link", { name: "Get Sigo for Mac" })).toHaveAttribute(
          "href",
          "https://sigo.sh/download/mac",
        );
        await expect(page.getByText("sigo computer link --device-code")).toBeVisible();
        const sidebar = page.getByRole("complementary", { name: "Sidebar" });
        await expect(sidebar.getByRole("button", { name: /New Bot|New Space/ })).toHaveCount(0);
      } else {
        await expect(page).toHaveURL(/\/login/);
        expect(
          await page.evaluate(() => localStorage.getItem("sigo-account:https://api.sigo.sh")),
        ).toBeNull();
        await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
        expect(reads).toBe(1);
      }
      expect(await page.evaluate(() => sessionStorage.getItem("flashed"))).toBeNull();
    },
  );
}
test("A browser keeps the files of the site, and never the page or the release probe", async ({
  request,
}) => {
  const origin = await host.ready;
  const page = await (await request.get(origin)).text();
  const files = [
    ...page.matchAll(
      /(?:href|src)="(\/(?:assets|home)\/[^"]+\.(?:js|css)|\/appearance-boot\.js)"/g,
    ),
  ];
  expect(files.length).toBeGreaterThan(20);
  const caching = async (path: string) =>
    (await request.get(origin + path)).headers()["cache-control"];
  for (const path of new Set(files.map(([, path]) => path ?? "")))
    expect(await caching(path), path).toBe("public, max-age=60, stale-while-revalidate=31536000");
  expect(await caching("/")).toBe("public, max-age=0, must-revalidate");
  expect(await caching("/version.json")).toBe("no-store");
});

test("The workbench opens in its own color while its files are on their way", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() =>
    localStorage.setItem("sigo:appearance", JSON.stringify({ theme: "dark" })),
  );
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  for (const late of ["**/home/home-*.css", "**/assets/*.css"])
    await page.route(late, async (route) => {
      await held;
      await route.fallback();
    });
  const ground = () =>
    page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  await page.goto(site + "?workspaces=a", { waitUntil: "commit" });
  await expect.poll(ground).toBe("rgb(11, 11, 14)");
  release();
  await expect(page.locator("#root")).toBeAttached();
  expect(await ground()).toBe("rgb(11, 11, 14)");
});

test("Deep links, account routes and Desktop keep the SPA shell", async ({ page }) => {
  for (const path of [
    "?workspaces=a",
    "?explainers=a",
    "?service=https%3A%2F%2Fapi.sigo.sh",
    "login",
    "device",
    "join/example",
    "oauth/callback",
    "desktop/connected",
    "computers/a",
    "#handoff=example",
    "",
  ]) {
    if (!path) {
      await page.goto("about:blank");
      await page.addInitScript(() => {
        Reflect.set(window, "sigoDesktopBridge", {});
      });
    }
    await page.goto(site + path);
    await expect(page.locator("#root"), path).toBeAttached();
    await expect(page.locator(".wh")).toHaveCount(0);
    if (path.startsWith("?")) await expect(page).toHaveURL(/\/login/);
  }
});

test.describe("The star field", () => {
  const frame = (page: Page) =>
    page.locator(".wh-sky canvas").evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  const moves = async (page: Page) => {
    const before = await frame(page);
    await page.waitForTimeout(250);
    return before !== (await frame(page));
  };

  test("plays by itself, and its button pauses it", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(site);
    await expect.poll(() => moves(page)).toBe(true);
    await page.getByRole("button", { name: "Pause animation" }).click();
    expect(await moves(page)).toBe(false);
    await page.getByRole("button", { name: "Play animation" }).click();
    expect(await moves(page)).toBe(true);
  });

  test("stops while it is out of view", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(site);
    await page.locator(".wh-foot").scrollIntoViewIfNeeded();
    await expect(page.locator(".wh-sky")).not.toBeInViewport();
    await expect.poll(() => moves(page)).toBe(false);
    await page.locator(".wh-nav").scrollIntoViewIfNeeded();
    await expect.poll(() => moves(page)).toBe(true);
  });

  test("rests with reduced motion until its button is pressed", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(site);
    await page.evaluate(() => document.fonts.ready);
    const play = page.getByRole("button", { name: "Play animation" });
    await expect(play).toBeVisible();
    await expect.poll(() => moves(page)).toBe(false);
    await play.click();
    expect(await moves(page)).toBe(true);
  });
});
