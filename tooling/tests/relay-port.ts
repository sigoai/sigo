import { createServer } from "node:net";

// Collision-free listen ports for relay (Miniflare/workerd) fixtures shared by parallel Playwright workers.
//
// An OS-assigned port (`listen(0)`) is released before Miniflare binds it, so two workers can be handed the same
// port, or another process can take it in the gap (EADDRINUSE). Instead each worker owns a private slice of the
// range below the OS ephemeral ports, keyed by its parallel index, and probes within that slice. Nothing else
// allocates inside a worker's slice, so the probe-then-bind gap cannot race with another worker.

const RANGE_START = 20_000;
const SLICE_SIZE = 500;
const MAX_WORKERS = 40;

let cursor = 0;

function parallelIndex(): number {
  const raw = Number(process.env.TEST_PARALLEL_INDEX ?? 0);
  return Number.isInteger(raw) && raw >= 0 ? raw % MAX_WORKERS : 0;
}

function isFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

/** Next free port in this worker's private slice. */
export async function relayPort(): Promise<number> {
  const base = RANGE_START + parallelIndex() * SLICE_SIZE;
  for (let attempt = 0; attempt < SLICE_SIZE; attempt += 1) {
    const port = base + (cursor++ % SLICE_SIZE);
    if (await isFree(port)) return port;
  }
  throw new Error(`No free relay port in ${base}-${base + SLICE_SIZE - 1}.`);
}
