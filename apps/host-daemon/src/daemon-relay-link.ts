import type { ServiceDiscovery } from "@sigo/access/server";
import {
  previewProxyRequestSchema,
  RELAY_PREVIEW_REQUEST,
  RELAY_PREVIEW_RESPONSE,
} from "@sigo/cloud-environments/contract";
import type { PreviewProxyRequest, PreviewProxyResponse } from "@sigo/cloud-environments/contract";
import type { HostDaemonDiagnostics } from "@sigo/environment/contract";
import { runRelayConnector } from "@sigo/environment/server";
import type { Carrier } from "@sigo/secure-channel";

import type { RelaySupervisor } from "./relay-supervisor.ts";

export interface DaemonRelayLinkOptions {
  readonly stateDirectory: string;
  readonly environmentId: string;
  readonly identity: Awaited<
    ReturnType<typeof import("@sigo/environment/server").loadRelayIdentity>
  >;
  readonly shutdown: AbortSignal;
  readonly serviceDiscovery: ServiceDiscovery;
  readonly serviceOrigin: () => URL | undefined;
  acceptChannel: (carrier: Carrier, signal: AbortSignal) => Promise<void>;
  readonly relaySupervisor: () => Pick<RelaySupervisor, "refresh" | "connectionStatus"> | undefined;
  readonly coreDiagnostics: () => Promise<HostDaemonDiagnostics["core"]>;
  readonly onReady: (sendFrame: (frame: string) => void) => void;
  readonly preview: (request: PreviewProxyRequest) => Promise<PreviewProxyResponse>;
  readonly runtimeFrame: (frame: string) => boolean;
  /** An on-demand Runtime supervisor owns webhook delivery frames; in daemon Bot runtime is only the fallback. */
  readonly hasRuntimeSupervisor: () => boolean;
  readonly botFrame: (frame: string, sendFrame: (frame: string) => void) => boolean;
}

/** Relay connection lifecycle, Remote Live Preview frames, and diagnostics. */
export interface DaemonRelayLink {
  refresh(): void;
  onControlFrame(frame: string, sendFrame: (frame: string) => void): boolean;
  diagnostics(): Promise<HostDaemonDiagnostics>;
  sendFrame(): ((frame: string) => void) | undefined;
}

export function createDaemonRelayLink(deps: DaemonRelayLinkOptions): DaemonRelayLink {
  const { environmentId, identity, serviceDiscovery } = deps;
  const shutdown = { signal: deps.shutdown };
  const serviceOrigin = deps.serviceOrigin;
  let relay: AbortController | undefined;
  let relayConnected: AbortSignal | undefined;
  let relaySend: ((frame: string) => void) | undefined;
  async function readDiagnostics(): Promise<HostDaemonDiagnostics> {
    const relayStatus = deps.relaySupervisor()?.connectionStatus();
    const [core, connection] = await Promise.all([deps.coreDiagnostics(), relayStatus]);
    return {
      core,
      relay:
        connection ??
        (relayConnected && !relayConnected.aborted
          ? "connected"
          : relay
            ? "disconnected"
            : "unconfigured"),
    };
  }

  /** (Re)connect Relay based on the current account link: once at startup and once after linking; stays local-only if no Service is linked. */
  function refreshRelay() {
    const relaySupervisor = deps.relaySupervisor();
    if (relaySupervisor) {
      relaySupervisor.refresh();
      return;
    }
    relay?.abort();
    relay = undefined;
    if (shutdown.signal.aborted) return;
    const service = serviceOrigin();
    if (!service) return;
    const current = new AbortController();
    relay = current;
    const signal = AbortSignal.any([shutdown.signal, current.signal]);
    void runRelayConnector(
      {
        relay: (relaySignal) => serviceDiscovery.relay(service.origin, relaySignal),
        environmentId,
        identity,
        channelKeyPublication: {
          service,
          directory: deps.stateDirectory,
        },
        acceptChannel: deps.acceptChannel,
        onReady(sendFrame, connected) {
          relayConnected = connected;
          relaySend = sendFrame;
          deps.onReady(sendFrame);
        },
        onControlFrame: handleRelayControl,
      },
      signal,
    ).catch((error: unknown) => {
      if (!signal.aborted) console.error(error);
    });
  }

  function handleRelayControl(frame: string, sendFrame: (frame: string) => void): boolean {
    if (frame.startsWith(RELAY_PREVIEW_REQUEST)) {
      const rawJson = frame.slice(RELAY_PREVIEW_REQUEST.length);
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawJson);
      } catch {
        return true;
      }
      const parsed = previewProxyRequestSchema.safeParse(parsedJson);
      if (!parsed.success) return true;
      const preview = deps.preview(parsed.data);
      void preview
        .then((res) => {
          sendFrame(`${RELAY_PREVIEW_RESPONSE}${JSON.stringify(res)}`);
        })
        .catch(() => {
          sendFrame(
            `${RELAY_PREVIEW_RESPONSE}${JSON.stringify({
              requestId: parsed.data.requestId,
              status: 502,
              headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
              bodyBase64: Buffer.from(JSON.stringify({ error: "preview_proxy_failed" })).toString(
                "base64",
              ),
            })}`,
          );
        });
      return true;
    }
    if (deps.runtimeFrame(frame)) return true;
    if (deps.hasRuntimeSupervisor()) return false;
    return deps.botFrame(frame, sendFrame);
  }

  return {
    refresh: refreshRelay,
    onControlFrame: handleRelayControl,
    diagnostics: readDiagnostics,
    sendFrame: () => relaySend,
  };
}
