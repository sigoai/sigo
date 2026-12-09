import { fileURLToPath } from "node:url";

import { expect, test, type Page } from "@playwright/test";
import { Miniflare } from "miniflare";

import { webAssetConfig } from "./web-assets-config.ts";

// Motion infrastructure (ADR-0010): hosts only the static Web build; opening without service params shows "Open Sigo" and needs no account service.
// Global config runs with reduced motion; here we also verify the features bundle lazy-loads under default preferences.

let webHost: Miniflare | undefined;
let webOrigin = "";

test.beforeAll(async () => {
  webHost = new Miniflare({
    modules: true,
    script: "export default { fetch(request, env) { return env.ASSETS.fetch(request); } };",
    assets: {
      directory: fileURLToPath(new URL("../../apps/web/dist", import.meta.url)),
      binding: "ASSETS",
      // Same configuration as the production site (read from apps/web/wrangler.jsonc): fall back to the SPA shell when a path does not match a file.
      assetConfig: webAssetConfig(),
    },
    host: "127.0.0.1",
  });
  webOrigin = (await webHost.ready).origin;
});

test.afterAll(async () => {
  await webHost?.dispose();
});

/** Open the page and return the features bundle HTTP status (undefined if not requested) plus any page errors. */
async function openWorkbench(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const features = page
    .waitForResponse((response) => /\/assets\/features-[^/]+\.js$/.test(response.url()), {
      timeout: 5000,
    })
    .then((response) => response.status())
    .catch(() => undefined);
  await page.goto(webOrigin);
  await expect(page.getByRole("heading", { name: "Open Sigo" })).toBeVisible();
  return { featuresStatus: await features, errors };
}

/** Insert a probe node with a transition, a looping animation, and a spinner, then read their computed durations. */
function computedTimings(page: Page) {
  return page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.transition = "opacity 200ms";
    probe.style.animation = "pulse 2s infinite";
    const spinner = document.createElement("div");
    spinner.className = "animate-spin";
    document.body.append(probe, spinner);
    const style = getComputedStyle(probe);
    return {
      transition: style.transitionDuration,
      animation: style.animationDuration,
      iterations: style.animationIterationCount,
      spinner: getComputedStyle(spinner).animationDuration,
    };
  });
}

test("减少动态效果：过渡和循环动画压到近乎 0、只跑一轮，spinner 照常转", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { featuresStatus, errors } = await openWorkbench(page);
  expect(featuresStatus).toBe(200);
  expect(errors).toEqual([]);
  expect(await computedTimings(page)).toEqual({
    transition: "1e-05s",
    animation: "1e-05s",
    iterations: "1",
    spinner: "1s",
  });
});

test("默认偏好：motion 特性包懒加载成功，CSS 动画保持设计时长", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const { featuresStatus, errors } = await openWorkbench(page);
  expect(featuresStatus).toBe(200);
  expect(errors).toEqual([]);
  expect(await computedTimings(page)).toEqual({
    transition: "0.2s",
    animation: "2s",
    iterations: "infinite",
    spinner: "1s",
  });
});

test("In progress status ping pulses 3 times, pauses while the window is inactive, then rests with no running animation", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await openWorkbench(page);
  const ping = await page.evaluate(() => {
    delete document.documentElement.dataset.motionPaused;
    const node = document.createElement("span");
    node.className = "animate-status-ping";
    node.dataset.slot = "status-ping";
    document.body.append(node);
    const style = getComputedStyle(node);
    const running = { iterations: style.animationIterationCount, state: style.animationPlayState };
    document.documentElement.dataset.motionPaused = "";
    const paused = getComputedStyle(node).animationPlayState;
    delete document.documentElement.dataset.motionPaused;
    return { running, paused, duration: style.animationDuration };
  });
  expect(ping).toEqual({
    running: { iterations: "3", state: "running" },
    paused: "paused",
    duration: "1.25s",
  });
  // 3 x 1.25s, then the compositor has nothing left to tick: no status-ping animation remains.
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            document
              .getAnimations()
              .filter(
                (animation) =>
                  animation instanceof CSSAnimation &&
                  animation.animationName === "sigo-status-ping",
              ).length,
        ),
      { timeout: 6000 },
    )
    .toBe(0);
});
