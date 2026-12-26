import {
  EnvironmentService,
  isDaemonRpcError,
  StatusCode,
  UpdateStage,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";

/** How far an update is that this device asked another computer for. */
export type ComputerUpdateProgress =
  | "checking"
  | "downloading"
  | "installing"
  | "upToDate"
  | "failed";

/** How long a computer may take to come back before the update counts as failed. */
const RESTART_LIMIT_MS = 3 * 60_000;

const PROGRESS: Partial<Record<UpdateStage, ComputerUpdateProgress>> = {
  [UpdateStage.CHECKING]: "checking",
  [UpdateStage.DOWNLOADING]: "downloading",
  [UpdateStage.INSTALLING]: "installing",
  [UpdateStage.UP_TO_DATE]: "upToDate",
  [UpdateStage.FAILED]: "failed",
};

/** Asks the computer behind `rpc` to update itself. Its protocol version does not matter (ADR-0108). */
export async function* requestComputerUpdate(
  rpc: DaemonRpcClient,
  signal: AbortSignal,
): AsyncGenerator<ComputerUpdateProgress> {
  for await (const { stage } of rpc.serverStream(
    EnvironmentService.method.requestUpdate,
    {},
    { signal },
  )) {
    const progress = PROGRESS[stage];
    if (progress) yield progress;
  }
}

/**
 * Publishes the stages of `request` until the update ends or `signal` aborts. The connection breaks off
 * when the computer restarts, so that is no failure until it stays away. Whoever shows the computer
 * sees it come back.
 */
export async function followComputerUpdate(
  request: (signal: AbortSignal) => AsyncIterable<ComputerUpdateProgress>,
  signal: AbortSignal,
  publish: (progress: ComputerUpdateProgress) => void,
): Promise<void> {
  publish("checking");
  try {
    for await (const progress of request(signal)) {
      if (signal.aborted) return;
      publish(progress);
      if (progress === "upToDate" || progress === "failed") return;
    }
  } catch (error) {
    if (signal.aborted) return;
    if (isDaemonRpcError(error) && error.status !== StatusCode.UNAVAILABLE) {
      publish("failed");
      return;
    }
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(done, RESTART_LIMIT_MS);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
  if (!signal.aborted) publish("failed");
}
