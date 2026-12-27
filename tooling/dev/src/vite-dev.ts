import { join } from "node:path";

import { createServer, type Plugin } from "vite";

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
  /** This instance's Host daemon environment; omitted when no Host daemon runs. */
  environmentId?: string;
  /** Service that pages use when their address has no `?service=`; omitted to keep the one from the shell. */
  officialService?: string;
  /** Dependency cache; set it so that two dev servers of one worktree do not rewrite each other's cache. */
  cacheDir?: string;
  /** Instance name: shown in page title and status bar. */
  instance: string;
  branch: string;
}

export interface RunningViteDev {
  readonly port: number;
  close(): Promise<void>;
}

const MAX_PORT_ATTEMPTS = 100;

function isPortInUse(error: unknown): boolean {
  if (
    error instanceof Error &&
    "code" in error &&
    (error as { code?: unknown }).code === "EADDRINUSE"
  )
    return true;
  return error instanceof Error && /Port \d+ is already in use|EADDRINUSE/.test(error.message);
}

export async function startViteDev(options: ViteDevOptions): Promise<RunningViteDev> {
  // Vite exposes VITE_* variables from process.env to the page; read only in the dev server (see dev-instance.ts).
  process.env["VITE_SIGO_DEV_INSTANCE"] = options.instance;
  process.env["VITE_SIGO_DEV_BRANCH"] = options.branch;
  if (options.environmentId) process.env["VITE_SIGO_DEV_LOCAL_ENVIRONMENT"] = options.environmentId;
  else delete process.env["VITE_SIGO_DEV_LOCAL_ENVIRONMENT"];
  if (options.officialService) process.env["VITE_SIGO_OFFICIAL_SERVICE"] = options.officialService;
  const web = join(repositoryRoot, "apps/web");
  for (let attempt = 0; attempt < MAX_PORT_ATTEMPTS; attempt++) {
    const port = options.port + attempt;
    // Vite's dev server installs SIGTERM/stdin-exit handlers that call process.exit() before the
    // launcher can stop its own children. Keep lifecycle ownership here: remove listeners Vite adds.
    const existingSigterm = new Set(process.listeners("SIGTERM"));
    const existingStdinEnd = new Set(process.stdin.listeners("end"));
    const removeViteLifecycleListeners = () => {
      for (const listener of process.listeners("SIGTERM"))
        if (!existingSigterm.has(listener)) process.off("SIGTERM", listener);
      for (const listener of process.stdin.listeners("end"))
        if (!existingStdinEnd.has(listener)) process.stdin.off("end", listener);
    };
    const server = await createServer({
      configFile: join(web, "vite.config.ts"),
      root: web,
      ...(options.cacheDir && { cacheDir: options.cacheDir }),
      clearScreen: false,
      plugins: [workspaceSources(), crossOriginIsolation()],
      server: {
        host: "127.0.0.1",
        port,
        strictPort: true,
        // Pin HMR WebSocket to Vite itself so embedded desktop Web surfaces connect directly to Vite HMR.
        hmr: { protocol: "ws", host: "127.0.0.1", clientPort: port },
        headers: CROSS_ORIGIN_ISOLATION,
      },
    });
    try {
      await server.listen();
      removeViteLifecycleListeners();
      const address = server.httpServer?.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      return { port: actualPort, close: () => server.close() };
    } catch (error: unknown) {
      // Failed listen may still have opened watchers or partial state; close before retrying or surfacing.
      await server.close().catch(() => undefined);
      removeViteLifecycleListeners();
      if (!isPortInUse(error)) throw error;
    }
  }
  throw new Error(`Unable to start Vite dev server on a free port starting at ${options.port}.`);
}
