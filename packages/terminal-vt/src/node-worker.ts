// Node worker_threads parser worker entrypoint (for tests and tooling).
import { parentPort } from "node:worker_threads";

import { startVtWorker } from "./worker.ts";

const port = parentPort;
if (!port) throw new Error("node-worker can only run inside worker_threads.");
startVtWorker({
  postMessage: (message, transfer) => port.postMessage(message, (transfer ?? []) as never),
  onMessage: (handler) => port.on("message", handler),
});
