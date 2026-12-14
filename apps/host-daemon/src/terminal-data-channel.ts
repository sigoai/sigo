// Terminal data channel (SIGO-284, ADR-0028): a channel carries multiple terminals, forwarding raw bytes
// from core directly in binary records without JSON or base64. This module is the public entrypoint and
// re-exports the channel registry, the per-channel data pump, and the mount input handlers.

export {
  TerminalDataChannels,
  type ChannelRefusal,
  type OpenChannel,
  type RecordTransport,
  type TerminalDataChannelOptions,
} from "./terminal-data-channels.ts";
