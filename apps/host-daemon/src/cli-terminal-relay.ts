import {
  decodeTerminalRecords,
  encodeTerminalRecord,
  TerminalRecordError,
  type TerminalReference,
  type UpstreamRecord,
} from "@sigo/terminals/contract";

import { CLI_TERMINAL_MOUNT_ID, CLI_TERMINAL_RELAY_PATH } from "./cli-terminal-attach-contract.ts";
import type { StreamChannelRegistration } from "./stream-socket.ts";
import type { TerminalDataChannels } from "./terminal-data-channel.ts";
import { terminalRecordsChannel } from "./terminal-records-socket.ts";

/** CLI attach exposes a single visible mount with terminal input and sizing. */
export class AttachRecords {
  readonly #reference: TerminalReference | undefined;
  #mounted = false;

  constructor(reference?: TerminalReference) {
    this.#reference = reference;
  }

  decode(bytes: Uint8Array): UpstreamRecord {
    const records = decodeTerminalRecords(bytes, "up");
    const record = records[0];
    if (records.length !== 1 || !record)
      throw new TerminalRecordError("out_of_range", "invalid attach record");
    if (record.kind === "budget") return record;
    if (record.mountId !== CLI_TERMINAL_MOUNT_ID)
      throw new TerminalRecordError("out_of_range", "invalid attach mount");
    switch (record.kind) {
      case "mount": {
        const actual = record.reference;
        const expected = this.#reference;
        if (
          this.#mounted ||
          !record.visible ||
          !record.resume ||
          (expected &&
            (actual.environmentId !== expected.environmentId ||
              actual.coreId !== expected.coreId ||
              actual.address !== expected.address))
        )
          throw new TerminalRecordError("out_of_range", "invalid attach reference");
        this.#mounted = true;
        return record;
      }
      case "take":
      case "input":
      case "resize":
      case "unmount":
        if (this.#mounted) return record;
    }
    throw new TerminalRecordError("out_of_range", "unsupported attach record");
  }
}

/** CLI-originated Relay connections are gated separately from ordinary trusted-device workbenches. */
export function cliTerminalRelayChannel(
  channels: TerminalDataChannels,
  allowWrites: () => boolean,
): StreamChannelRegistration {
  const base = terminalRecordsChannel(channels);
  return {
    ...base,
    route: { ...base.route, path: CLI_TERMINAL_RELAY_PATH },
    authorize: (access, proof) => (access.relay ? base.authorize(access, proof) : "device_only"),
    open(access, ws) {
      const records = new AttachRecords();
      const channel = base.open(
        {
          ...access,
          controlScopeId: `cli:${access.controlScopeId}`,
          ...(access.terminalReplayScope && {
            terminalReplayScope: `cli:${access.terminalReplayScope}`,
          }),
          mayControl: () => allowWrites() && access.mayControl(),
        },
        ws,
      );
      return {
        message(bytes) {
          try {
            channel.message(encodeTerminalRecord(records.decode(bytes)));
          } catch (error) {
            if (!(error instanceof TerminalRecordError)) throw error;
            ws.close(1002, "protocol_error");
          }
        },
        close: () => channel.close(),
      };
    },
  };
}
