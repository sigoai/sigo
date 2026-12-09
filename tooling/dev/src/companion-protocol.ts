import { z } from "zod";

// IPC messages between the dev entrypoint and the Companion child process.

export const companionConfigSchema = z.object({
  stateDirectory: z.string(),
  coreSocket: z.string(),
  /** 0 lets the OS assign a port; on restarts, reuse the first assigned port so the Vite proxy does not need to change. */
  port: z.number().int().min(0).max(65535),
  pageOrigins: z.array(z.string()),
  localSecret: z.string(),
  webAssets: z.string(),
  /** Computer name shown in "My computers" (`--agent` names it after the worktree); hostname when omitted. */
  computerName: z.string().min(1).optional(),
});

export type CompanionConfig = z.infer<typeof companionConfigSchema>;

export const companionReportSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ready"), port: z.number().int(), localWorkbenchUrl: z.string() }),
  z.object({ kind: z.literal("already_running"), detail: z.string() }),
]);

export type CompanionReport = z.infer<typeof companionReportSchema>;
