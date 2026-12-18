import { configDefaults, defineConfig } from "vitest/config";

import { artifactTestFiles } from "./tooling/check/artifact-test-files.ts";

// Single unit-test entry point: web (jsdom), mobile (RN stubs), server (API and Relay Workers in Miniflare + real D1 migrations), relay (Relay Worker alone), self-host (combined bundle), turbo-cache (remote cache Worker), desktop (pure main-process logic), terminals (terminal wire contract), brand (logo geometry), design-tokens (token gates), keymap (shortcut registry), terminal-renderer (wgpu renderer, real browser WebGPU), terminal-vt (wasm libghostty-vt local terminal engine), terminal-view (real browser), design-harness (design:check), dev (pnpm dev entry), tooling.
export default defineConfig({
  test: {
    projects: [
      "apps/web/vitest.config.ts",
      "apps/mobile/vitest.config.ts",
      "apps/relay/vitest.config.ts",
      "apps/server/vitest.config.ts",
      "apps/self-host/vitest.config.ts",
      "apps/turbo-cache/vitest.config.ts",
      "apps/desktop-electron/vitest.config.ts",
      "contexts/accounts/vitest.config.ts",
      "contexts/relay/vitest.config.ts",
      "contexts/terminals/vitest.config.ts",
      "contexts/layout/vitest.config.ts",
      "contexts/environment/vitest.config.ts",
      "contexts/files/vitest.config.ts",
      "contexts/conversations/vitest.config.ts",
      "contexts/notifications/vitest.config.ts",
      "contexts/bots/vitest.config.ts",
      "contexts/skills/vitest.config.ts",
      "contexts/routines/vitest.config.ts",
      "contexts/connectors/vitest.config.ts",
      "contexts/model-access/vitest.config.ts",
      "contexts/cloud-environments/vitest.config.ts",
      "contexts/workspaces/vitest.config.ts",
      "contexts/tasks/vitest.config.ts",
      "contexts/documents/vitest.config.ts",
      "packages/brand/vitest.config.ts",
      "packages/code-view/vitest.config.ts",
      "packages/collab/vitest.config.ts",
      "packages/design-tokens/vitest.config.ts",
      "packages/commands/vitest.config.ts",
      "packages/keymap/vitest.config.ts",
      "packages/sqlite-store/vitest.config.ts",
      "packages/sync-store/vitest.config.ts",
      "packages/secure-channel/vitest.node.config.ts",
      "packages/secure-channel/vitest.browser.config.ts",
      "apps/web/vitest.browser.config.ts",

      "packages/state/vitest.config.ts",
      "packages/streaming-render/vitest.config.ts",
      "packages/daemon-protocol/vitest.config.ts",
      "packages/desktop-bridge/vitest.config.ts",
      "packages/decision-protocol/vitest.config.ts",
      "packages/bot-tooling/vitest.config.ts",
      "packages/pi-brain-adapter/vitest.config.ts",
      "packages/terminal-renderer/vitest.config.ts",
      "packages/terminal-vt/vitest.config.ts",
      "packages/terminal-view/vitest.config.ts",
      "tooling/design/vitest.config.ts",
      "tooling/dev/vitest.config.ts",
      "tooling/email-templates/vitest.config.ts",
      "tooling/release/vitest.config.ts",
      {
        resolve: {
          conditions: ["@sigo/source", "module", "browser", "development|production"],
        },
        ssr: {
          resolve: {
            conditions: ["@sigo/source", "module", "node", "development|production"],
            externalConditions: ["@sigo/source", "node", "module-sync"],
          },
        },
        test: {
          name: "tooling",
          environment: "node",
          exclude: [...configDefaults.exclude, ...artifactTestFiles],
          include: [
            "tooling/check/**/*.test.mjs",
            "tooling/ghostty/**/*.test.ts",
            "tooling/harness/**/*.test.mjs",
            "tooling/tests/**/*.test.mjs",
            "tooling/ticket/**/*.test.mjs",
            "tooling/bench/**/*.test.ts",
            ".agents/skills/**/*.test.mjs",
          ],
        },
      },
      {
        resolve: {
          conditions: ["@sigo/source", "module", "browser", "development|production"],
        },
        ssr: {
          resolve: {
            conditions: ["@sigo/source", "module", "node", "development|production"],
            externalConditions: ["@sigo/source", "node", "module-sync"],
          },
        },
        test: {
          name: "artifacts",
          environment: "node",
          include: artifactTestFiles,
        },
      },
    ],
  },
});
