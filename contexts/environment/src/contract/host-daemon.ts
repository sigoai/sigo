import { z } from "zod";

/** The application hosting the daemon. The value is recorded for display. */
export const hostDaemonLauncherSchema: z.ZodEnum<{ desktop: "desktop"; cli: "cli" }> = z.enum([
  "desktop",
  "cli",
]);
export type HostDaemonLauncher = z.infer<typeof hostDaemonLauncherSchema>;

/** Running Host daemon instance (holder of the single-instance lock): host, PID, and start time in ms. */
export const hostDaemonHolderSchema: z.ZodObject<{
  host: typeof hostDaemonLauncherSchema;
  pid: z.ZodNumber;
  startedAt: z.ZodNumber;
}> = z.object({
  host: hostDaemonLauncherSchema,
  pid: z.number().int().positive(),
  startedAt: z.number().int().nonnegative(),
});
export type HostDaemonHolder = z.infer<typeof hostDaemonHolderSchema>;

/**
 * Desktop's hosting state for Host daemon. `restarting` covers starting up and waiting for backoff restart after an unexpected exit;
 * `external` means another Host daemon (typically CLI sigo) already serves the state directory: Desktop connects as a client via
 * local credentials without managing its lifecycle, and takes over hosting after it exits.
 */
export const hostDaemonStateSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      state: z.ZodEnum<{ running: "running"; restarting: "restarting"; stopped: "stopped" }>;
    }>,
    z.ZodObject<{ state: z.ZodLiteral<"external">; holder: typeof hostDaemonHolderSchema }>,
  ],
  "state"
> = z.discriminatedUnion("state", [
  z.object({ state: z.enum(["running", "restarting", "stopped"]) }),
  z.object({ state: z.literal("external"), holder: hostDaemonHolderSchema }),
]);
export type HostDaemonState = z.infer<typeof hostDaemonStateSchema>;

/**
 * Display copy for a Host daemon holder: `headline` is a single-line status (tray, settings heading),
 * and `detail` includes the PID and start time (`sigo status`, startup refusal, settings details).
 */
export function describeHostDaemonHolder({ host, pid, startedAt }: HostDaemonHolder): {
  headline: string;
  detail: string;
} {
  const headlinePlace = host === "desktop" ? "desktop app" : "CLI";
  const detailPlace = host === "desktop" ? "Desktop app" : "CLI";
  const since = new Date(startedAt).toLocaleString("en-US", { hour12: false });
  return {
    headline: `Computer service running via ${headlinePlace}`,
    detail: `${detailPlace} (PID ${pid}, since ${since})`,
  };
}
