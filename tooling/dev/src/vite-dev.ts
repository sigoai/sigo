import { join } from "node:path";

import { createServer, type Plugin, type ViteDevServer } from "vite";

import { readWorkspacePackages, repositoryRoot, workspaceSource } from "./workspace-sources.ts";

// Dev entrypoint Vite: reuses `apps/web/vite.config.ts` and adds three things --
// resolving `@sigo/*` to workspace sources (so context edits also hot-reload), proxying `/api` to this instance's Host daemon,
// and passing the local environment id and instance name to the page via `VITE_SIGO_DEV_*` (`apps/web/src/features/environment/dev-instance.ts`).

/** Resolve `@sigo/*` to source files, sharing the same mapping as Host daemon subprocess source-hooks.ts. */
function workspaceSources(): Plugin {
  const packages = readWorkspacePackages();
  return {
    name: "sigo:dev-workspace-sources",
    enforce: "pre",
    resolveId(source) {
      return workspaceSource(packages, source);
    },
  };
}

// Cross-origin isolation (ADR-0028): local terminal engine and renderer share a screen SharedArrayBuffer, matching Host daemon's local page headers.
const CROSS_ORIGIN_ISOLATION = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
} as const;

/**
 * Attach cross-origin isolation headers to every response: `server.headers` only applies to static files and modules,
 * whereas Vite 8's SPA HTML fallback (`/`, deep links) omits them and leaves `crossOriginIsolated` false (SIGO-298).
 * This middleware runs before Vite's own middlewares.
 */
function crossOriginIsolation(): Plugin {
  return {
    name: "sigo:dev-cross-origin-isolation",
    configureServer(server) {
      server.middlewares.use((_request, response, next) => {
        for (const [name, value] of Object.entries(CROSS_ORIGIN_ISOLATION))
          response.setHeader(name, value);
        next();
      });
    },
  };
}

export interface ViteDevOptions {
  port: number;
  environmentId: string;
  /** Instance name: shown in page title and status bar. */
  instance: string;
  branch: string;
}

export async function startViteDev(options: ViteDevOptions): Promise<ViteDevServer> {
  // Vite exposes VITE_* variables from process.env to the page; read only in the dev server (see dev-instance.ts).
  process.env["VITE_SIGO_DEV_INSTANCE"] = options.instance;
  process.env["VITE_SIGO_DEV_BRANCH"] = options.branch;
  process.env["VITE_SIGO_DEV_LOCAL_ENVIRONMENT"] = options.environmentId;
  const web = join(repositoryRoot, "apps/web");
  const server = await createServer({
    configFile: join(web, "vite.config.ts"),
    root: web,
    clearScreen: false,
    plugins: [workspaceSources(), crossOriginIsolation()],
    server: {
      host: "127.0.0.1",
      port: options.port,
      strictPort: true,
      // Pin HMR WebSocket to Vite itself so embedded desktop Web surfaces connect directly to Vite HMR.
      hmr: { protocol: "ws", host: "127.0.0.1", clientPort: options.port },
      headers: CROSS_ORIGIN_ISOLATION,
    },
  });
  await server.listen();
  return server;
}
