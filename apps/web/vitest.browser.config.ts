import { expect } from "@playwright/test";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineBrowserCommand, playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

const sharedInbox = defineBrowserCommand(async ({ context, page }) => {
  const fixture = new URL("/test/channel-worker-fixture.html", page.url());
  const first = await context.newPage();
  const second = await context.newPage();
  const separate = await context.newPage();
  try {
    const readInbox = (target: typeof page) => target.locator("output");
    await first.goto(fixture.href);
    await expect(readInbox(first)).toHaveAttribute("data-live", "true");
    const generation = await readInbox(first).getAttribute("data-generation");
    if (!generation) throw new Error("The first tab missed its Inbox snapshot.");

    await second.goto(fixture.href);
    await expect(readInbox(second)).toHaveAttribute("data-generation", generation);
    await expect(readInbox(second)).toHaveAttribute("data-live", "true");

    fixture.searchParams.set("account", "another-account");
    await separate.goto(fixture.href);
    await expect(readInbox(separate)).toHaveAttribute("data-live", "true");
    await expect(readInbox(separate)).not.toHaveAttribute("data-generation", generation);

    await first.getByRole("button", { name: "Watch" }).click();
    await expect(readInbox(first)).toHaveAttribute("data-watching", "true");
    await first.close();
    await expect(async () => {
      await second.getByRole("button", { name: "Read released count" }).click();
      await expect(readInbox(second)).toHaveAttribute("data-released", "1", { timeout: 300 });
    }).toPass({ timeout: 5_000 });
    const seq = Number(await readInbox(second).getAttribute("data-seq"));
    await expect
      .poll(async () => Number(await readInbox(second).getAttribute("data-seq")))
      .toBeGreaterThan(seq);
    await expect(readInbox(second)).toHaveAttribute("data-generation", generation);
    await expect(readInbox(second)).toHaveAttribute("data-live", "true");
    return readInbox(second).getAttribute("data-live");
  } finally {
    await Promise.all([first.close(), second.close(), separate.close()]);
  }
});

export default defineConfig({
  // Components render as in the production build: with React Compiler and their real styles.
  plugins: [tailwindcss(), react({ compiler: true })],
  resolve: {
    conditions: ["@sigo/source", "module", "browser", "development|production"],
    dedupe: ["react", "react-dom", "@tanstack/react-query", "@tanstack/react-db"],
  },
  ssr: {
    resolve: {
      conditions: ["@sigo/source", "module", "node", "development|production"],
      externalConditions: ["@sigo/source", "node", "module-sync"],
    },
  },
  optimizeDeps: {
    include: [
      "zod",
      "@sigo/daemon-protocol > @bufbuild/protobuf",
      "@sigo/daemon-protocol > @bufbuild/protobuf/codegenv2",
      "@sigo/daemon-protocol > @bufbuild/protobuf/wire",
      "@sigo/daemon-protocol > @bufbuild/protobuf/wkt",
      "@sigo/secure-channel > fflate",
      "@sigo/state > zustand/vanilla",
      "@sigo/state > zustand/vanilla/shallow",
      "@sigo/workspaces > @orpc/contract",
    ],
  },
  worker: { format: "es" },
  test: {
    name: "web-browser",
    include: ["test/**/*.browser.test.{ts,tsx}"],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
      commands: { sharedInbox },
    },
  },
});
