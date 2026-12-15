import type { ChannelEndReason } from "@sigo/terminals/contract";
import type { TerminalControl } from "@sigo/terminals/server";

import type { MaybeAsync } from "./access-authority.ts";
import type { OpenImageLanding } from "./terminal-data-images.ts";
import { DataChannel } from "./terminal-data-pump.ts";
import { TerminalReplay } from "./terminal-replay.ts";
import type { BinarySendMode } from "./websocket-server.ts";
import type { WorkbenchAccess } from "./workbench.ts";

/** Remote peer of the channel: implemented by the transport layer. */
export interface RecordTransport {
  /** Send encoded record bytes and return current pending writable bytes. */
  send(bytes: Uint8Array, mode?: BinarySendMode): number;
  /** Resolves when pending bytes drain (or connection closes). */
  drained(): Promise<void>;
  /** Close the connection (after `end` record has been sent); called once. */
  close(reason: ChannelEndReason): void;
}

export interface TerminalDataChannelOptions {
  terminalControl: TerminalControl;
  log?: (message: string) => void;
  /** Host daemon is stopping: channels ending now report `shutdown` instead of core change. */
  shuttingDown?: () => boolean;
  /** Landing handler for image paste (defaults to herdr-core file RPC; tests provide a stub). */
  openImageLanding?: OpenImageLanding;
}

/** Opened channel: transport passes incoming messages to `receive` and calls `close` on peer disconnect. */
export interface OpenChannel {
  receive(bytes: Uint8Array): void;
  close(): void;
}

export type ChannelRefusal = "session_required" | "invalid_request" | "invalid_proof";

/** Registry of open Terminal data channels: pre-open authorization and shutdown fan-out. */
export class TerminalDataChannels {
  readonly #options: TerminalDataChannelOptions;
  readonly #channels = new Set<DataChannel>();
  readonly #replay = new TerminalReplay();

  constructor(options: TerminalDataChannelOptions) {
    this.#options = options;
  }

  /** Number of currently open channels. */
  get size(): number {
    return this.#channels.size;
  }

  /** Pre-open authorization: session valid; Trusted devices also require an `observe`-purpose proof-of-possession (Local owner needs no proof). */
  authorize(access: WorkbenchAccess, proof: unknown): MaybeAsync<ChannelRefusal | undefined> {
    if (!access.active()) return "session_required";
    return access.authorize("observe", proof);
  }

  /** Open a channel (caller has already called `authorize`): sends `hello` first, then mounts, takes, and writes input per received records. */
  open(access: WorkbenchAccess, transport: RecordTransport): OpenChannel {
    const channel = new DataChannel(this.#options, this.#replay, access, transport, () =>
      this.#channels.delete(channel),
    );
    this.#channels.add(channel);
    channel.start();
    return channel;
  }

  /** End all channels (Host daemon stopping). */
  closeAll(reason: ChannelEndReason): void {
    // Each channel removes itself from the Set on end; deleting the current entry during Set iteration is safe.
    for (const channel of this.#channels) channel.end(reason);
    this.#replay.closeAll();
  }
}
