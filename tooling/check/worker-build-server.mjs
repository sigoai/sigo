import { buildWorkerPackages } from "./worker-build.mjs";

export const WORKER_PACKAGES = [
  "@sigo/server",
  "@sigo/relay-worker",
  "@sigo/explainer-public",
  "@sigo/self-host",
];

export function setup() {
  // Turbo already built these Workers. A nested build can replace shared dist files during Vite's build.
  if (process.env.TURBO_HASH) return;
  buildWorkerPackages(WORKER_PACKAGES);
}
