/** Default maximum size of a single stream message unless its route specifies a limit. */
export const DEFAULT_MAX_STREAM_MESSAGE_BYTES: number = 1024 * 1024;

/** Message and loopback upgrade metadata for Host daemon stream routes. */
export interface StreamRoute {
  readonly path: string;
  readonly protocol: string;
  readonly contentType?: string;
  readonly maxMessageBytes?: number;
  readonly maxPendingDownstreamBytes?: number;
}
