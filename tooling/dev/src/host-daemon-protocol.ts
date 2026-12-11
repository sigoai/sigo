import { z } from "zod";

// IPC messages between the dev entrypoint and the Host daemon child process.

export const hostDaemonConfigSchema = z.object({
  stateDirectory: z.string(),
  coreSocket: z.string(),
  /** 0 lets the OS assign a port; on restarts, reuse the first assigned port so the Vite proxy does not need to change. */
  port: z.number().int().min(0).max(65535),
  pageOrigins: z.array(z.string()),
  localSecret: z.string(),
  webAssets: z.string(),
});

export type HostDaemonConfig = z.infer<typeof hostDaemonConfigSchema>;

export const hostDaemonReportSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ready"), port: z.number().int(), localWorkbenchUrl: z.string() }),
  z.object({ kind: z.literal("already_running"), detail: z.string() }),
]);

export type HostDaemonReport = z.infer<typeof hostDaemonReportSchema>;
