import { execFile } from "node:child_process";
import { existsSync, readFileSync, watch } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { z } from "zod";

// Worker bundles for `pnpm dev:workspace`: built from workspace sources (no `dist` of contexts or packages needed) into
// their own directory, so a running dev Service never changes the `dist` that tests and releases use.

const WORKERS = ["server", "relay"] as const;
const REBUILD_DEBOUNCE_MS = 200;
const run = promisify(execFile);
const sourceMapSchema = z.object({ sources: z.array(z.string()) });

/** Absolute paths of the files in a bundle, read from its source map. */
export function bundleInputs(sourceMapPath: string): string[] {
  const { sources } = sourceMapSchema.parse(JSON.parse(readFileSync(sourceMapPath, "utf8")));
  return sources.map((source) => resolve(dirname(sourceMapPath), source));
}

export class WorkerBundles {
  readonly #root: string;
  readonly #out: string;
  /** Files whose edits need a rebuild; undefined after a failed build, when any source may be the fix. */
  #inputs: ReadonlySet<string> | undefined;

  constructor(root: string, out: string) {
    this.#root = root;
    this.#out = out;
  }

  /** Builds both Workers; returns whether a bundle changed. */
  async build(): Promise<boolean> {
    this.#inputs = undefined;
    const before = this.#contents();
    await Promise.all(WORKERS.map((worker) => this.#bundle(worker)));
    this.#inputs = new Set(
      WORKERS.flatMap((worker) => bundleInputs(join(this.#out, worker, "index.js.map"))),
    );
    return this.#contents().some((content, index) => content !== before[index]);
  }

  #contents() {
    return WORKERS.map((worker) => {
      const path = join(this.#out, worker, "index.js");
      return existsSync(path) ? readFileSync(path, "utf8") : undefined;
    });
  }

  /** Builds the API Worker that can write thousands of Tasks at once (`bulkTasksHost` of `startService`). */
  async buildBulkTasks(): Promise<void> {
    await this.#bundle("server", "test-bulk-tasks", "test/workers/bulk-tasks-host.ts");
  }

  async #bundle(worker: (typeof WORKERS)[number], directory = "", ...entry: string[]) {
    const cwd = join(this.#root, "apps", worker);
    const out = join(this.#out, worker, directory);
    await run(
      join(cwd, "node_modules/.bin/wrangler"),
      ["deploy", "--env", "", "--dry-run", "--outdir", out, ...entry],
      {
        cwd,
        env: {
          ...process.env,
          WRANGLER_BUILD_CONDITIONS: "@sigo/source,workerd,worker,browser",
        },
        maxBuffer: 16 * 1024 * 1024,
      },
    );
  }

  isInput(path: string): boolean {
    if (path.includes("/node_modules/") || path.includes("/dist/")) return false;
    if (path.startsWith(join(this.#root, "apps/server/migrations/"))) return path.endsWith(".sql");
    return this.#inputs ? this.#inputs.has(path) : /(?<!\.test)\.ts$/.test(path);
  }

  /** Calls `onChange` after edits to bundled sources or D1 migrations, one call at a time. Returns a stop function. */
  watch(onChange: (path: string) => Promise<void>): () => void {
    let timer: NodeJS.Timeout | undefined;
    let running = false;
    let waiting: string | undefined;
    const flush = async () => {
      if (running) return;
      running = true;
      while (waiting !== undefined) {
        const path = waiting;
        waiting = undefined;
        await onChange(path);
      }
      running = false;
    };
    const watchers = ["apps/server", "apps/relay", "contexts", "packages"].map((directory) =>
      watch(join(this.#root, directory), { recursive: true }, (_event, file) => {
        const path = file && join(this.#root, directory, file);
        if (!path || !this.isInput(path)) return;
        waiting = path;
        clearTimeout(timer);
        timer = setTimeout(() => void flush(), REBUILD_DEBOUNCE_MS);
      }),
    );
    return () => {
      clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
    };
  }
}
