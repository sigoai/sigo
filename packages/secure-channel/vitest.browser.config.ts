import { playwright } from "@vitest/browser-playwright";
import type { ViteUserConfig } from "vitest/config";

const config: ViteUserConfig = {
  resolve: {
    conditions: ["@sigo/source", "module", "browser", "development|production"],
  },
  ssr: {
    resolve: {
      conditions: ["@sigo/source", "module", "node", "development|production"],
      externalConditions: ["@sigo/source", "node", "module-sync"],
    },
  },
  optimizeDeps: { include: ["fflate"] },
  test: {
    name: "secure-channel-browser",
    include: ["test/**/*.test.ts"],
    // Golden vector replays read committed JSON files through node:fs, so they run in the node project only.
    exclude: ["test/golden-*.test.ts"],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
};

export default config;
