import { hostDaemonHolderSchema } from "@sigo/environment/contract";
import { z } from "zod";

// Host messages between the main process and the managed Host daemon utility process (ADR-0014). Both sides treat each other as external input and narrow by schema.
// Only lifecycle messages remain (ready / stop / already-running). Core selection (SIGO-165), account linking (once linked, Host daemon reconnects to Relay on its own), takeover, viewing,
// focus, presence, device management, and "Add phone" are all handled via the API by the window or main process acting as a normal Host daemon client (Local owner).

/** Environment variable carrying the main process's binary to Host daemon, which runs the Chat bridge with it. */
export const ELECTRON_EXEC_ENV = "SIGO_ELECTRON_EXEC";

/**
 * Main process -> Host daemon. `records` transfers a MessagePort alongside the message: the window's data channel worker is on the other end (SIGO-289),
 * and `cookie` is the Local owner session cookie (`name=value`) for this window, which Host daemon uses to identify the Local owner and takeover scope.
 */
export const hostMessageSchema = z.union([
  z.literal("stop"),
  z.strictObject({ kind: z.literal("secure-channel"), cookie: z.string().min(1).max(4096) }),
  z.strictObject({ kind: z.literal("records"), cookie: z.string().min(1).max(4096) }),
  z.strictObject({ kind: z.literal("files"), cookie: z.string().min(1).max(4096) }),
  z.strictObject({ kind: z.literal("conversations"), cookie: z.string().min(1).max(4096) }),
]);
export type HostMessage = z.infer<typeof hostMessageSchema>;

/** Host daemon -> Main process. */
export const hostDaemonMessageSchema = z.union([
  z.literal("ready"),
  z.object({ kind: z.literal("already-running"), holder: hostDaemonHolderSchema }),
]);
