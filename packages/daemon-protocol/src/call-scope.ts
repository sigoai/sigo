import { DaemonRpcError } from "./errors.ts";
import { StatusCode } from "./gen/index.ts";

/** `setTimeout` fires immediately for delays above a signed 32-bit integer. */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

/** Cancellation scope of one RPC call: the parent signal combined with an optional deadline. */
export interface CallScope {
  /** Aborts with the parent's own reason, or with `DEADLINE_EXCEEDED` on expiry. */
  readonly signal: AbortSignal;
  /** Whether the deadline, rather than the parent signal, ended the call. */
  readonly expired: boolean;
  /** Stop the deadline timer and detach from the parent signal. */
  dispose(): void;
}

export function openCallScope(
  method: string,
  parent: AbortSignal | undefined,
  deadlineMs: number,
): CallScope {
  const controller = new AbortController();
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onParentAbort = () => {
    clearTimeout(timer);
    controller.abort(parent?.reason);
  };
  if (parent?.aborted) {
    onParentAbort();
  } else {
    parent?.addEventListener("abort", onParentAbort, { once: true });
    if (deadlineMs > 0) {
      timer = setTimeout(
        () => {
          if (controller.signal.aborted) return;
          expired = true;
          controller.abort(
            new DaemonRpcError(
              StatusCode.DEADLINE_EXCEEDED,
              "",
              `RPC ${method} exceeded its ${deadlineMs} ms deadline.`,
            ),
          );
        },
        Math.min(deadlineMs, MAX_TIMER_DELAY_MS),
      );
    }
  }
  return {
    signal: controller.signal,
    get expired() {
      return expired;
    },
    dispose() {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onParentAbort);
    },
  };
}

/** Settle with `work`, or reject with the abort reason as soon as `signal` aborts. */
export function raceAbort<T>(work: PromiseLike<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    const detach = () => signal.removeEventListener("abort", onAbort);
    work.then(
      (value) => {
        detach();
        resolve(value);
      },
      (error: unknown) => {
        detach();
        reject(error);
      },
    );
  });
}
