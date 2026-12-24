import type { TerminalWorkerEvent } from "./terminal-port.ts";

/** Starts the Worker of one terminal. It stops itself after the `close` command. */
export function startTerminalWorker({
  signal,
  received,
  failed,
}: {
  /** Ends the listening, not the Worker. */
  signal: AbortSignal;
  received: (event: TerminalWorkerEvent) => void;
  failed: () => void;
}): Worker {
  const worker = new Worker(new URL("./terminal.worker.ts", import.meta.url), {
    type: "module",
    name: "sigo-terminal",
  });
  worker.addEventListener(
    "message",
    ({ data }: MessageEvent<TerminalWorkerEvent>) => received(data),
    { signal },
  );
  worker.addEventListener(
    "error",
    () => {
      failed();
      // Its script may never run, so it may never read the close command.
      worker.terminate();
    },
    { signal },
  );
  return worker;
}
