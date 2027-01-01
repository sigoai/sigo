import { fileURLToPath } from "node:url";

import { mergeConfig, type Plugin } from "vite";

import web from "./vite.config.ts";

// The Web build that Sigo.app carries for its Web surfaces (`pnpm build:desktop`). Desktop draws
// terminals natively, so this build leaves out the Web workbench and its wasm (ADR-0098);
// apps/desktop/scripts/check-no-web-workbench.mjs checks the package.

const workbench = fileURLToPath(new URL("./src/features/workbench/", import.meta.url));
const browserShell = fileURLToPath(new URL("./src/features/shell/web-shell.tsx", import.meta.url));
const ABSENT = "\0sigo-absent-workbench";

/** Replaces the page that opens the workbench. `enforceShell` redirects Desktop before it can load. */
function withoutWorkbench(): Plugin {
  return {
    name: "sigo-without-workbench",
    enforce: "pre",
    async resolveId(source, importer, options) {
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      return resolved?.id === browserShell || resolved?.id.startsWith(workbench) ? ABSENT : null;
    },
    load(id) {
      return id === ABSENT
        ? "export const WebShell = () => null; export default () => null;"
        : null;
    },
  };
}

export default mergeConfig(web, {
  plugins: [withoutWorkbench()],
  environments: {
    client: { build: { outDir: "dist-desktop" } },
    ssr: { build: { outDir: "node_modules/.cache/start-ssr-desktop" } },
  },
});
