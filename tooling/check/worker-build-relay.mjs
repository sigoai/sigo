import { buildWorkerPackages } from "./worker-build.mjs";

export const WORKER_PACKAGES = ["@sigo/relay-worker"];

export function setup() {
  // The Turbo test task depends on the Worker build. Only standalone Vitest needs to build it.
  if (process.env.TURBO_HASH) return;
  buildWorkerPackages(WORKER_PACKAGES);
}
