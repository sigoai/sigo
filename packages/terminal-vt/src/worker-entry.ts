// Browser parser worker entrypoint: `new Worker(new URL("@sigo/terminal-vt/worker-entry", import.meta.url), { type: "module" })`.
import { startVtWorker } from "./worker.ts";

declare const self: DedicatedWorkerGlobalScope;

startVtWorker({
  postMessage: (message, transfer) => self.postMessage(message, transfer ?? []),
  onMessage: (handler) => self.addEventListener("message", (event) => handler(event.data)),
});
