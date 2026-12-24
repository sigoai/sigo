export const DEFAULT_RECONNECT_BASE_MS = 500;
export const DEFAULT_RECONNECT_MAX_MS = 15_000;

export function isBrowserOffline(): boolean {
  const nav = (globalThis as { readonly navigator?: { readonly onLine?: unknown } }).navigator;
  return nav?.onLine === false;
}

/** Settles like `work`, or rejects once the network is lost: a dead socket may never answer or close. */
export function untilLost<T>(work: PromiseLike<T>, lost: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abandon = () => reject(new Error("The network dropped before the Service answered."));
    lost.addEventListener("abort", abandon, { once: true });
    void Promise.resolve(work)
      .then(resolve, reject)
      .finally(() => lost.removeEventListener("abort", abandon));
  });
}
