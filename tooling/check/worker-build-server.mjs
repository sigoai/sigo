import { buildWorkerPackages } from "./worker-build.mjs";

export const WORKER_PACKAGES = ["@sigo/server", "@sigo/relay-worker", "@sigo/explainer-public"];

export function setup() {
  buildWorkerPackages(WORKER_PACKAGES);
}
