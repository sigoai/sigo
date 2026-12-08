import type { Page } from "@playwright/test";

export const calibratedExitKey = "Control+Shift+F12";

/** Pre-seed calibrated browser preferences for other workbench journeys; calibration tests go through the public UI. */
export async function seedTerminalKeyboardCalibration(page: Page, origin: string) {
  await page.addInitScript((expectedOrigin) => {
    if (location.origin !== expectedOrigin) return;
    const ua = navigator.userAgent;
    const platform = /Windows/.test(ua)
      ? "windows"
      : /Macintosh/.test(ua)
        ? "macos"
        : /Linux/.test(ua)
          ? "linux"
          : "other";
    const key = `sigo:keyboard:web:${platform}`;
    if (localStorage.getItem(key) === null)
      localStorage.setItem(
        key,
        JSON.stringify({
          version: 1,
          platform,
          host: "web",
          terminalExit: "F12",
        }),
      );
  }, origin);
}

export async function withPreferenceLock(page: Page, key: string, operation: () => Promise<void>) {
  const releaseEvent = "sigo-test-release-keyboard-lock";
  await page.evaluate(
    ({ key, releaseEvent }) =>
      new Promise<void>((acquired, reject) => {
        void navigator.locks
          .request(
            key,
            () =>
              new Promise<void>((release) => {
                window.addEventListener(releaseEvent, () => release(), { once: true });
                acquired();
              }),
          )
          .catch(reject);
      }),
    { key, releaseEvent },
  );
  try {
    await operation();
  } finally {
    await page.evaluate((event) => window.dispatchEvent(new Event(event)), releaseEvent);
  }
}

export function preferenceLocks(page: Page, key: string, state: "held" | "pending") {
  return page.evaluate(
    async ({ key, state }) =>
      (await navigator.locks.query())[state]?.filter(({ name }) => name === key).length,
    { key, state },
  );
}
