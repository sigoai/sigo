import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";

import { fakeGitHub } from "../../../apps/server/test/fake-github.ts";
import { startService, type TestService } from "../../../apps/server/test/service.ts";
import { ensureProtoGenerated } from "../../dev/src/host-daemon-supervisor.ts";
import { startViteDev } from "../../dev/src/vite-dev.ts";
import { repositoryRoot } from "../../dev/src/workspace-sources.ts";
import { startAccountWebHost } from "../account-fixture.ts";
import { freePort, startGitHubFront } from "../github-front.ts";
import {
  prepareWorkspaceData,
  writeWorkspaceData,
  type WorkspaceData,
  type WorkspaceDataResult,
} from "./data.ts";
import { WorkerBundles } from "./worker-bundles.ts";

// Everything that Workspaces, Tasks, Projects, Documents, and Explainers need: a local Service, a GitHub sign-in that
// always approves, and the Web app. No Desktop, Host daemon, core, or Rust build. Signals, locks, and output belong to
// the caller (`cli.ts`).

const BUILD_COMMAND =
  "pnpm exec turbo run build --filter=@sigo/web --filter=@sigo/server --filter=@sigo/relay-worker";

/** An edit to Worker sources or migrations and what became of it. */
export type ServiceUpdate =
  | { readonly file: string; readonly milliseconds: number }
  | { readonly file: string; readonly error: unknown };

/** Vite and Workers bundled from the sources; both follow edits. */
export interface WorkspaceSources {
  readonly from: "sources";
  /** Holds the Worker bundles and Vite's dependency cache. */
  readonly cache: string;
  /** Preferred ports: browsers key the session and the local replica by origin, so they should stay the same. */
  readonly webPort: number;
  readonly servicePort: number;
  readonly onServiceUpdate: (update: ServiceUpdate) => void;
}

/** The built `dist` of Web, API Worker, and Relay Worker, on free ports. */
export interface WorkspaceBuild {
  readonly from: "build";
}

export interface WorkspaceEnvironmentOptions {
  readonly code: WorkspaceSources | WorkspaceBuild;
  /** Keeps the data here; without it the data is temporary and `dispose` deletes it. */
  readonly directory?: string;
  /** Written only when `directory` does not exist yet. */
  readonly data: WorkspaceData;
}

export interface WorkspaceEnvironment {
  /** Address to open in a browser. */
  readonly page: string;
  readonly service: TestService;
  readonly github: ReturnType<typeof fakeGitHub>;
  readonly data: WorkspaceDataResult;
  dispose(): Promise<void>;
}

/** Cleanups run once, last one first; one that fails does not keep the others from running. */
class Cleanups {
  readonly #steps: (() => unknown)[] = [];
  #running: Promise<void> | undefined;

  add(step: () => unknown) {
    this.#steps.push(step);
  }

  get started() {
    return this.#running !== undefined;
  }

  run(): Promise<void> {
    this.#running ??= this.#runAll();
    return this.#running;
  }

  async #runAll() {
    const errors: unknown[] = [];
    for (const step of this.#steps.toReversed()) {
      try {
        await step();
      } catch (error: unknown) {
        errors.push(error);
      }
    }
    if (errors.length > 0)
      throw new AggregateError(errors, "The Workspace environment did not stop cleanly.");
  }
}

function requireBuild(data: WorkspaceData) {
  const missing = [
    "apps/web/dist/index.html",
    "apps/server/dist/index.js",
    "apps/relay/dist/index.js",
    ...(data === "large" ? ["apps/server/dist/test-bulk-tasks/bulk-tasks-host.js"] : []),
  ].filter((path) => !existsSync(join(repositoryRoot, path)));
  if (missing.length > 0)
    throw new Error(`The build is missing ${missing.join(", ")}. Run: ${BUILD_COMMAND}`);
}

async function buildSources(cache: string, data: WorkspaceData) {
  ensureProtoGenerated();
  const root = join(cache, "bundles");
  const bundles = new WorkerBundles(repositoryRoot, root);
  await Promise.all([bundles.build(), data === "large" && bundles.buildBulkTasks()]);
  return { bundles, root };
}

/** Rebuilds and restarts the Service after edits. Returns a stop function. */
function followSources(
  bundles: WorkerBundles,
  service: TestService,
  onUpdate: WorkspaceSources["onServiceUpdate"],
  stopped: () => boolean,
) {
  return bundles.watch(async (path) => {
    if (stopped()) return;
    const file = relative(repositoryRoot, path);
    const started = Date.now();
    try {
      const changed = await bundles.build();
      if (stopped() || (!changed && !path.endsWith(".sql"))) return;
      await service.restart();
      onUpdate({ file, milliseconds: Date.now() - started });
    } catch (error: unknown) {
      if (!stopped()) onUpdate({ file, error });
    }
  });
}

/** Starts the Web app and returns its origin. */
async function startWeb(
  code: WorkspaceEnvironmentOptions["code"],
  service: string,
  cleanups: Cleanups,
): Promise<string> {
  if (code.from === "build") {
    const host = startAccountWebHost();
    cleanups.add(() => host.dispose());
    return new URL(await host.ready).origin;
  }
  const vite = await startViteDev({
    port: code.webPort,
    instance: `${basename(repositoryRoot)} workspace`,
    branch: "local Service",
    cacheDir: join(code.cache, "vite"),
    officialService: service,
  });
  cleanups.add(() => vite.close());
  return `http://127.0.0.1:${vite.port}`;
}

function temporaryDirectory(cleanups: Cleanups): string {
  const root = mkdtempSync(join(tmpdir(), "sigo-workspace-"));
  cleanups.add(() => rmSync(root, { recursive: true, force: true }));
  return join(root, "data");
}

async function start(
  { code, directory, data }: WorkspaceEnvironmentOptions,
  cleanups: Cleanups,
): Promise<Omit<WorkspaceEnvironment, "dispose">> {
  if (code.from === "build") requireBuild(data);
  const sources = code.from === "sources" ? await buildSources(code.cache, data) : undefined;
  const bundleRoot = sources && { bundleRoot: sources.root };
  const port = await freePort(code.from === "sources" ? code.servicePort : 0);
  const origin = `http://127.0.0.1:${port}`;

  const persistRoot = directory ?? temporaryDirectory(cleanups);
  const result = await prepareWorkspaceData(persistRoot, data, async (draft) => {
    if (data !== "empty")
      await writeWorkspaceData(data, { persistRoot: draft, origin, ...bundleRoot });
  });

  const webOrigin = await startWeb(code, origin, cleanups);
  const github = fakeGitHub();
  const target = await freePort();
  const service = await startService({
    origin,
    port: target,
    relayPort: await freePort(),
    webOrigin,
    persistRoot,
    ...bundleRoot,
    outbound: github.outbound,
    // Built code with 10,000 Tasks is for measuring, so the store runs as deployed, without its row checks.
    ...(code.from === "build" &&
      data === "large" && {
        bindings: { SIGO_VERIFY_SYNC_CONTRACT: "0" },
      }),
  }).catch((error: unknown) => {
    // Without a Service nobody used this directory, and leaving it would keep the next start from writing the data.
    if (result.state === "failed") rmSync(persistRoot, { recursive: true, force: true });
    throw error;
  });
  cleanups.add(() => service.dispose());
  const front = await startGitHubFront({ port, target, github });
  cleanups.add(() => {
    front.close();
    front.closeAllConnections();
  });
  if (code.from === "sources" && sources)
    cleanups.add(
      followSources(sources.bundles, service, code.onServiceUpdate, () => cleanups.started),
    );

  const page = new URL("/", webOrigin);
  // Vite pages know this Service as the official one; a build learns it from the address.
  if (code.from === "build") page.searchParams.set("service", origin);
  return { page: page.href, service, github, data: result };
}

export async function startWorkspaceEnvironment(
  options: WorkspaceEnvironmentOptions,
): Promise<WorkspaceEnvironment> {
  const cleanups = new Cleanups();
  try {
    return { ...(await start(options, cleanups)), dispose: () => cleanups.run() };
  } catch (error: unknown) {
    await cleanups.run().catch(() => {
      // The start error is the one to report.
    });
    throw error;
  }
}
