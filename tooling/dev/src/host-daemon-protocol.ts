import { z } from "zod";

// IPC messages between the dev entrypoint and the Host daemon child process.

export const hostDaemonConfigSchema = z.object({
  stateDirectory: z.string(),
  coreSocket: z.string(),
});

export type HostDaemonConfig = z.infer<typeof hostDaemonConfigSchema>;

export const hostDaemonReportSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("ready"),
    socket: z.string(),
    pid: z.number().int().positive(),
    version: z.string().min(1),
  }),
  z.object({ kind: z.literal("already_running"), detail: z.string() }),
]);

export type HostDaemonReport = z.infer<typeof hostDaemonReportSchema>;
