import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

import { externalizeShellScripts } from "./shell-csp-plugin.ts";

// ADR-0011: TanStack Start runs in SPA mode only. The SPA shell is prerendered in Node at build
// time and written to `index.html` at the output root; there is no runtime SSR, server functions,
// or server routes. Client assets go directly to `dist/` (`@sigo/web/assets`), and SSR assets used
// for prerendering go into node_modules cache rather than the deployable output.
// React Compiler uses native Oxc (oxc-transform-react), placed after tanstackStart(); fall back to
// @rolldown/plugin-babel per ADR-0005 if behavior diverges from Babel.

/** A build without the app-signing certificate advertises no Android association. */
function androidAppLinks(): Plugin {
  return {
    name: "sigo-android-app-links",
    applyToEnvironment: (environment) => environment.name === "client",
    generateBundle() {
      const fingerprint = process.env["VITE_SIGO_ANDROID_APP_SIGNING_SHA256"]?.toUpperCase();
      if (fingerprint && !/^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(fingerprint)) {
        throw new Error(
          "VITE_SIGO_ANDROID_APP_SIGNING_SHA256 must be a colon-separated SHA-256 fingerprint.",
        );
      }
      const statements = fingerprint
        ? [
            {
              relation: ["delegate_permission/common.handle_all_urls"],
              target: {
                namespace: "android_app",
                package_name: "sh.sigo.app",
                sha256_cert_fingerprints: [fingerprint],
              },
            },
          ]
        : [];
      this.emitFile({
        type: "asset",
        fileName: ".well-known/assetlinks.json",
        source: JSON.stringify(statements, null, 2) + "\n",
      });
    },
  };
}

/** `/version.json` in the client output: the commit the release workflow deployed (`SIGO_RELEASE_SHA`, `dev` locally). */
function releaseVersion(): Plugin {
  return {
    name: "sigo-release-version",
    applyToEnvironment: (environment) => environment.name === "client",
    generateBundle() {
      const version = {
        service: "sigo-web",
        sha: process.env["SIGO_RELEASE_SHA"] || "dev",
        ...(process.env["VITE_SIGO_OFFICIAL_RELEASE"] === "1" && { mode: "official-service" }),
      };
      this.emitFile({
        type: "asset",
        fileName: "version.json",
        source: `${JSON.stringify(version)}\n`,
      });
    },
  };
}

export default defineConfig({
  define: {
    "import.meta.env.VITE_SIGO_RELEASE_SHA": JSON.stringify(process.env["SIGO_RELEASE_SHA"] || ""),
  },
  resolve: {
    dedupe: ["react", "react-dom", "@tanstack/react-query", "@tanstack/react-db"],
  },
  plugins: [
    tanstackStart({
      spa: { enabled: true, prerender: { outputPath: "/index" } },
      router: { quoteStyle: "double", semicolons: true },
    }),
    tailwindcss(),
    react({ compiler: true }),
    externalizeShellScripts(),
    releaseVersion(),
    androidAppLinks(),
  ],
  environments: {
    client: { build: { outDir: "dist" } },
    ssr: { build: { outDir: "node_modules/.cache/start-ssr", emptyOutDir: true } },
  },
  // Pin the build-time prerender server to IPv4 so Node's fetch cannot resolve localhost to ::1 and get refused.
  preview: { host: "127.0.0.1" },
  // ESM workers allow Rolldown to code-split lazy per-language Shiki grammars (ADR-0039).
  worker: { format: "es" },
  // Manifest lets tooling/tests/web-bundle.test.mjs verify initial chunk composition (e.g., lazy loading of motion feature chunks).
  build: { manifest: true },
});
