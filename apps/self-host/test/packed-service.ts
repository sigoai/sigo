import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { addAbortListener } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { Miniflare } from "miniflare";
import { unstable_getMiniflareWorkerOptions } from "wrangler";

// Fixture for the packed self-host bundle (one Worker, one origin): Playwright's self-host spec boots it the way
// `wrangler dev` would, with Wrangler's own local D1 migration ledger.

const exec = promisify(execFile);
const wrangler = fileURLToPath(new URL("../node_modules/.bin/wrangler", import.meta.url).href);
const packer = fileURLToPath(new URL("../scripts/pack-self-host.ts", import.meta.url).href);

function untilAborted<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = addAbortListener(signal, () => reject(signal.reason));
    void pending.then(resolve, reject).finally(() => abort[Symbol.dispose]());
  });
}

export async function packSelfHost(directory: string) {
  await exec(process.execPath, [packer, directory], { timeout: 10_000 });
  return directory;
}

export function readPackedWorker(directory: string) {
  const { workerOptions, main } = unstable_getMiniflareWorkerOptions(
    join(directory, "wrangler.jsonc"),
  );
  if (!main || Object.keys(workerOptions.serviceBindings ?? {}).length) {
    throw new Error("The self-host package needs a Worker entry and no external Worker bindings.");
  }
  const contents = readFileSync(main);
  return {
    directory,
    workerOptions,
    entry: { type: "ESModule" as const, path: main, contents },
    sha256: createHash("sha256").update(contents).digest("hex"),
  };
}

export async function startPackedService(options: {
  artifact: ReturnType<typeof readPackedWorker>;
  persistTo: string;
  origin: URL;
  webOrigin: string;
  authSecret: string;
  /** Sign-in provider credentials and other bindings the caller wants set. */
  bindings: Record<string, string>;
  outbound: (request: Request) => Response | Promise<Response>;
  signal: AbortSignal;
}) {
  const { artifact, persistTo, origin, webOrigin, authSecret, outbound } = options;
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(30_000)]);
  signal.throwIfAborted();

  // Use Wrangler's migration ledger and the same local persistence layout as `wrangler dev`.
  const migrations = exec(
    wrangler,
    ["d1", "migrations", "apply", "DB", "--local", "--persist-to", persistTo],
    {
      cwd: artifact.directory,
      signal,
      // The banner checks npm for updates, which can keep the offline migration process open.
      env: { ...process.env, WRANGLER_HIDE_BANNER: "true" },
    },
  );
  const closed = new Promise<void>((resolve) => migrations.child.once("close", () => resolve()));
  try {
    await migrations;
  } finally {
    // Abort can reject execFile before Wrangler has closed its local database.
    await closed;
  }
  signal.throwIfAborted();

  const worker = new Miniflare({
    ...artifact.workerOptions,
    host: origin.hostname,
    port: Number(origin.port),
    d1Persist: join(persistTo, "v3", "d1"),
    r2Persist: join(persistTo, "v3", "r2"),
    durableObjectsPersist: join(persistTo, "v3", "do"),
    modulesRoot: artifact.directory,
    // Wrangler already bundled the entry. Avoid static scanning of unused Node-only imports.
    modules: [artifact.entry],
    bindings: {
      ...options.bindings,
      SIGO_SERVICE_ORIGIN: origin.origin,
      SIGO_WEB_ORIGIN: webOrigin,
      BETTER_AUTH_SECRET: authSecret,
      GOOGLE_CLIENT_ID: "",
      GOOGLE_CLIENT_SECRET: "",
    },
    outboundService: (request: Request) => outbound(request),
  });
  try {
    await untilAborted(worker.ready, signal);
    signal.throwIfAborted();
    return worker;
  } catch (error) {
    await worker.dispose();
    throw error;
  }
}
