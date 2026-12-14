import type { ViteUserConfig } from "vitest/config";

const config: ViteUserConfig = {
  test: { projects: ["vitest.node.config.ts", "vitest.browser.config.ts"] },
};

export default config;
