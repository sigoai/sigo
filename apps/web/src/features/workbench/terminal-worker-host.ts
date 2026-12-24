import type { TerminalFeed } from "./terminal-feed.ts";
import type { TerminalWorkerCommand, TerminalWorkerEvent } from "./terminal-port.ts";

type Post = (event: TerminalWorkerEvent, transfer?: Transferable[]) => void;

/**
 * Runs one terminal in its Worker. Commands wait for the parser in the order they arrived. When the
 * parser does not load, the Worker gives back every records stream it receives and still closes.
 */
export function serveTerminalWorker(
  scope: Pick<Window, "addEventListener" | "postMessage" | "close">,
  load: (post: Post) => Promise<TerminalFeed>,
): void {
  const post: Post = (event, transfer = []) => scope.postMessage(event, { transfer });
  const feed = load(post);
  feed.catch(() => post({ kind: "failed" }));

  scope.addEventListener("message", ({ data, ports }: MessageEvent<TerminalWorkerCommand>) => {
    void feed.then(
      (ready) => {
        ready.handle(data, ports[0]);
        if (data.kind === "close") void ready.closed.then(() => scope.close());
      },
      () => {
        for (const port of ports) {
          // The channel Worker may never see this end of the port close.
          port.postMessage({ kind: "cancel" });
          port.close();
        }
        if (data.kind === "close") scope.close();
      },
    );
  });
}
