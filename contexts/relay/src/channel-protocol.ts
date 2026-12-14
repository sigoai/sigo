import { z } from "zod";

export const CHANNEL_PING_PATH = "/api/channel/ping";

export const channelAccessReplySchema: z.ZodType<{
  status: "trusted" | "untrusted" | "revoked";
  challenge?: string | undefined;
}> = z.object({
  status: z.enum(["trusted", "untrusted", "revoked"]),
  challenge: z.string().max(128).optional(),
});

export const LOCAL_CHANNEL_PATH = "/api/channel/local";
export const LOCAL_CHANNEL_PROTOCOL = "sigo-local-channel-v2";
export const LOCAL_CHANNEL_FRAME_BYTES = 65_536;

/** Maximum idle lifetime for a Mobile channel after its last authenticated heartbeat. */
export const MOBILE_CHANNEL_IDLE_MS = 30_000;
