import type { ClientTransportScope, LocalCoreStatus } from "@sigo/environment/contract";
import { AlertTriangle } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "../../ui/index.ts";
import type { ReconnectSnapshot } from "./core-link.ts";

// Environment-layer banners for the four connection scopes (SIGO-262):
// 1. TransportLostBanner: explicitly indicates "client-to-environment transport lost" (Companion unreachable / Relay disconnected) without misreporting core loss;
// 2. RemoteCoreLostBanner: over Relay Web, explicitly indicates "host core unreachable on remote computer" (Relay and Companion remain connected).

function formatTime(at: number) {
  return new Date(at).toLocaleTimeString("en-US", { hour12: false });
}

function countdownText(retries: number, nextRetryAt: number | null, now: number): string {
  if (nextRetryAt === null) return "Reconnecting…";
  const seconds = Math.max(0, Math.ceil((nextRetryAt - now) / 1000));
  if (retries <= 0) return `Retrying in ${seconds}s`;
  return `Retried ${retries} ${retries === 1 ? "time" : "times"}, next in ${seconds}s`;
}

function coreRetryText({ retries, secondsLeft }: ReconnectSnapshot): string {
  if (secondsLeft === undefined) return "Reconnecting…";
  if (retries <= 0) return `Reconnecting in ${secondsLeft}s`;
  return `Retried ${retries} ${retries === 1 ? "time" : "times"}, next in ${secondsLeft}s`;
}

export function TransportLostBanner({
  transport,
  desktop,
  computerName,
  retries,
  nextRetryAt,
  retrying,
  onRetry,
}: {
  transport: Extract<ClientTransportScope, "companion_unavailable" | "relay_disconnected">;
  desktop: boolean;
  computerName?: string | undefined;
  retries: number;
  nextRetryAt: number | null;
  retrying: boolean;
  onRetry: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (nextRetryAt === null) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [nextRetryAt]);

  const title =
    transport === "companion_unavailable"
      ? "Companion connection lost"
      : `Connection to ${computerName || "this computer"} lost`;
  const detail =
    transport === "companion_unavailable"
      ? desktop
        ? "Input is paused for open terminals. Sigo will reconnect and resync the directory and layout automatically once Companion is back."
        : "Waiting for local Companion to return. The directory will resync automatically once it is back."
      : "The relay or the target computer's Companion is temporarily unreachable. Sigo will reconnect automatically once it is back.";

  return (
    <section
      aria-label={title}
      data-slot="transport-lost-banner"
      data-scope="client_transport"
      data-state={transport}
      className="flex flex-wrap items-center gap-3.5 border-b border-line-hair bg-status-attention-dim px-4.5 py-3 text-body"
    >
      <AlertTriangle aria-hidden="true" className="size-4.5 flex-none text-status-attention" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span role="status" className="flex flex-col gap-0.5">
          <span className="font-semibold">{title}</span>
          <span className="text-body-sm text-fg-muted">{detail}</span>
        </span>
        <span className="text-body-sm text-fg-muted">
          {countdownText(retries, nextRetryAt, now)}
        </span>
      </span>
      <Button type="button" size="small" variant="outline" disabled={retrying} onClick={onRetry}>
        Retry now
      </Button>
    </section>
  );
}

export function RemoteCoreLostBanner({
  computerName,
  coreStatus,
  reconnect,
  lastFrameAt,
  retrying,
  onRetry,
}: {
  computerName: string;
  coreStatus: LocalCoreStatus | undefined;
  reconnect: ReconnectSnapshot;
  lastFrameAt: number | null;
  retrying: boolean;
  onRetry: () => void;
}) {
  const state = coreStatus?.state ?? "unreachable";
  return (
    <section
      aria-label="Remote computer core unreachable"
      data-slot="remote-core-lost-banner"
      data-scope="local_core"
      data-state={state}
      className="pointer-events-auto relative z-40 flex flex-wrap items-center gap-3.5 border-b border-line-hair bg-status-attention-dim px-4.5 py-3 text-body"
    >
      <AlertTriangle aria-hidden="true" className="size-4.5 flex-none text-status-attention" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span role="alert" className="flex flex-col gap-0.5">
          <span className="font-semibold">Core unreachable on {computerName}</span>
          <span className="text-body-sm text-fg-muted">
            Relay and Companion are connected; waiting for herdr-core on this computer to recover.
          </span>
        </span>
        <span className="text-body-sm text-fg-muted">
          {coreRetryText(reconnect)}
          {lastFrameAt ? `. Last frame at ${formatTime(lastFrameAt)}.` : "."}
        </span>
      </span>
      <Button type="button" size="small" variant="primary" disabled={retrying} onClick={onRetry}>
        Retry now
      </Button>
    </section>
  );
}
