// Parse worker entrypoint (ADR-0028): spawned by the local terminal engine in the data channel worker, runs wasm libghostty-vt and writes the screen to SAB.
import { startVtWorker } from "@sigo/terminal-vt/worker";

/** Subset of Worker global scope used here (web compiles with DOM lib, without WebWorker lib). */
interface ParseScope {
  postMessage(message: unknown, transfer: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
}

const scope = globalThis as unknown as ParseScope;

startVtWorker({
  postMessage: (message, transfer) => scope.postMessage(message, transfer ?? []),
  onMessage: (handler) => scope.addEventListener("message", (event) => handler(event.data)),
});
