let workerPort: MessagePort | undefined;

/** The page's one port to the channel Worker, created on first use. */
export function portForPage(desktop: boolean): MessagePort {
  if (workerPort) return workerPort;
  // Electron's single workbench uses a dedicated Worker so loopback requests remain bound to its WebContents.
  if (!desktop && typeof SharedWorker === "function") {
    try {
      const shared = new SharedWorker(new URL("./channel.worker.ts", import.meta.url), {
        name: "sigo-secure-channel",
        type: "module",
      });
      workerPort = shared.port;
      workerPort.start();
      return workerPort;
    } catch {
      // A sandboxed browser may expose SharedWorker without allowing it in this context.
    }
  }
  const worker = new Worker(new URL("./channel.worker.ts", import.meta.url), { type: "module" });
  const { port1, port2 } = new MessageChannel();
  worker.postMessage("initialize", [port2]);
  workerPort = port1;
  workerPort.start();
  return workerPort;
}
