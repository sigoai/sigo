import { defineConfig } from "@playwright/test";

import { galleryServer } from "./gallery-server.ts";
import suite from "./playwright.config.ts";

export default defineConfig({
  ...suite,
  testMatch: "gallery.spec.ts",
  testIgnore: [],
  use: { reducedMotion: "reduce", trace: suite.use?.trace ?? "off" },
  // Retain the web project name for the existing platform-specific screenshot baselines.
  projects: [{ name: "web", use: { browserName: "chromium" } }],
  webServer: [galleryServer],
});
