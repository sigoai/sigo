import type { Page } from "@playwright/test";

// Data channel gate (ADR-0028): holds remote-computer messages between the page main thread and data channel worker to pin first-screen wait timing.
// Only message delivery timing is held; once released, messages arrive verbatim and frames/bytes still flow through the real Relay from the isolated PTY.
// - `link`: relay tunnel material sent from main thread to worker (`{t:"link", link:{kind:"relay"}}`). While held, the remote data channel is not open yet,
//   so the remote PTY receives no mount, take-control, or input.
// - `ready`: "first screen complete" notice from worker to main thread (held for remote mounts only). While held, take-control and resize have reached remote while the main area waits.

export type ChannelGateKind = "link" | "ready";

interface GateState {
  holding: Record<ChannelGateKind, boolean>;
  held: Record<ChannelGateKind, (() => void)[]>;
}

declare global {
  interface Window {
    sigoChannelGate?: {
      hold(kind: ChannelGateKind): void;
      held(kind: ChannelGateKind): number;
      release(kind: ChannelGateKind): void;
    };
  }
}

/**
 * Must be installed before `page.goto`: the data channel worker is created on the first terminal mount.
 * Gates listed in `holding` start held from initial page load (when navigating directly to a remote terminal URL before the page can call `hold`).
 */
export async function installChannelGate(page: Page, holding: readonly ChannelGateKind[] = []) {
  await page.addInitScript((initial: readonly ChannelGateKind[]) => {
    const state: GateState = {
      holding: { link: initial.includes("link"), ready: initial.includes("ready") },
      held: { link: [], ready: [] },
    };
    /** Relayed computers (routes that received relay tunnel material) and mounts attached to them. */
    const relayRoutes = new Set<string>();
    const mountRoutes = new Map<number, string>();
    const NativeWorker = Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        if (args[1]?.name !== "sigo-terminal-channel") return;
        const post = this.postMessage.bind(this) as (message: unknown, transfer?: unknown) => void;
        this.postMessage = (message: unknown, transfer?: unknown) => {
          const data = message as {
            t?: string;
            mountId?: number;
            environmentId?: string;
            route?: string;
            link?: { kind?: string; remote?: boolean };
          };
          if (data?.t === "mount" && data.mountId && data.environmentId)
            mountRoutes.set(data.mountId, data.environmentId);
          const remoteLink =
            data?.link?.kind === "relay" ||
            (data?.link?.kind === "port" && data.link.remote === true);
          if (data?.t === "link" && remoteLink && data.route) {
            relayRoutes.add(data.route);
            if (state.holding.link) {
              state.held.link.push(() => post(message, transfer));
              return;
            }
          }
          post(message, transfer);
        };
        this.addEventListener(
          "message",
          (event) => {
            const data = event.data as { t?: string; mountId?: number } | undefined;
            if (!state.holding.ready || !event.isTrusted || data?.t !== "ready") return;
            const route = data.mountId === undefined ? undefined : mountRoutes.get(data.mountId);
            if (!route || !relayRoutes.has(route)) return;
            event.stopImmediatePropagation();
            state.held.ready.push(() =>
              this.dispatchEvent(new MessageEvent("message", { data: event.data })),
            );
          },
          { capture: true },
        );
      }
    };
    window.sigoChannelGate = {
      hold(kind) {
        state.holding[kind] = true;
      },
      held: (kind) => state.held[kind].length,
      release(kind) {
        state.holding[kind] = false;
        for (const deliver of state.held[kind].splice(0)) deliver();
      },
    };
  }, holding);
  const gate = (kind: ChannelGateKind) => ({
    hold: () => page.evaluate((k) => window.sigoChannelGate!.hold(k), kind),
    held: () => page.evaluate((k) => window.sigoChannelGate!.held(k), kind),
    release: () => page.evaluate((k) => window.sigoChannelGate!.release(k), kind),
  });
  return { link: gate("link"), ready: gate("ready") };
}

export type ChannelGate = Awaited<ReturnType<typeof installChannelGate>>;
