import { z } from "zod";

/** Startup failure that the Host daemon recorded in `daemon-health.json` (ADR-0068). */
export const daemonStartupFailureSchema: z.ZodObject<{
  version: z.ZodString;
  code: z.ZodOptional<z.ZodString>;
  message: z.ZodString;
  consecutiveFailures: z.ZodNumber;
  firstFailureAt: z.ZodNumber;
  lastFailureAt: z.ZodNumber;
}> = z.object({
  version: z.string().max(64),
  code: z.string().max(256).optional(),
  message: z.string().max(2_000),
  consecutiveFailures: z.number().int().positive(),
  firstFailureAt: z.number().int().nonnegative(),
  lastFailureAt: z.number().int().nonnegative(),
});
export type DaemonStartupFailure = z.infer<typeof daemonStartupFailureSchema>;

/**
 * Why no Host daemon answers on the local socket: no socket exists, nothing accepts on it, its owner or
 * permissions are unsafe, or a connection opened but did not complete `Hello`.
 */
export const daemonUnavailableReasonSchema: z.ZodEnum<{
  not_running: "not_running";
  refused: "refused";
  unsafe_socket: "unsafe_socket";
  failed: "failed";
}> = z.enum(["not_running", "refused", "unsafe_socket", "failed"]);
export type DaemonUnavailableReason = z.infer<typeof daemonUnavailableReasonSchema>;

/** Degraded Host daemon module, as reported by `Hello`. */
export const daemonDegradedModuleSchema: z.ZodObject<{
  module: z.ZodString;
  code: z.ZodNumber;
  message: z.ZodString;
  recoveryAction: z.ZodString;
}> = z.object({
  module: z.string(),
  code: z.number().int(),
  message: z.string(),
  recoveryAction: z.string(),
});
export type DaemonDegradedModule = z.infer<typeof daemonDegradedModuleSchema>;

/** The part of the negotiated `Hello` that Desktop passes to its renderer. */
export const desktopDaemonHelloSchema: z.ZodObject<{
  protocolVersion: z.ZodNumber;
  appVersion: z.ZodString;
  features: z.ZodArray<z.ZodString>;
  degraded: z.ZodArray<typeof daemonDegradedModuleSchema>;
}> = z.object({
  protocolVersion: z.number().int(),
  appVersion: z.string(),
  features: z.array(z.string()),
  degraded: z.array(daemonDegradedModuleSchema),
});
export type DesktopDaemonHello = z.infer<typeof desktopDaemonHelloSchema>;

/**
 * State of Desktop's single connection to the local Host daemon (ADR-0083). `generation` increases with every
 * new socket. `paused` follows an explicit offline or removed intent. `reconnecting` still counts as in service until `graceDeadline` (epoch milliseconds).
 */
export const desktopDaemonStateSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      status: z.ZodLiteral<"paused">;
      startupHealth: z.ZodOptional<typeof daemonStartupFailureSchema>;
    }>,
    z.ZodObject<{ status: z.ZodLiteral<"connecting"> }>,
    z.ZodObject<{
      status: z.ZodLiteral<"connected">;
      hello: typeof desktopDaemonHelloSchema;
      generation: z.ZodNumber;
    }>,
    z.ZodObject<{
      status: z.ZodLiteral<"reconnecting">;
      graceDeadline: z.ZodNumber;
      lastHello: typeof desktopDaemonHelloSchema;
    }>,
    z.ZodObject<{
      status: z.ZodLiteral<"incompatible">;
      updateTarget: z.ZodEnum<{ client: "client"; daemon: "daemon" }>;
      daemonVersion: z.ZodOptional<z.ZodString>;
    }>,
    z.ZodObject<{
      status: z.ZodLiteral<"unavailable">;
      reason: typeof daemonUnavailableReasonSchema;
      startupHealth: z.ZodOptional<typeof daemonStartupFailureSchema>;
    }>,
  ],
  "status"
> = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("paused"),
    startupHealth: daemonStartupFailureSchema.optional(),
  }),
  z.object({ status: z.literal("connecting") }),
  z.object({
    status: z.literal("connected"),
    hello: desktopDaemonHelloSchema,
    generation: z.number().int().positive(),
  }),
  z.object({
    status: z.literal("reconnecting"),
    graceDeadline: z.number(),
    lastHello: desktopDaemonHelloSchema,
  }),
  z.object({
    status: z.literal("incompatible"),
    updateTarget: z.enum(["client", "daemon"]),
    daemonVersion: z.string().optional(),
  }),
  z.object({
    status: z.literal("unavailable"),
    reason: daemonUnavailableReasonSchema,
    startupHealth: daemonStartupFailureSchema.optional(),
  }),
]);
export type DesktopDaemonState = z.infer<typeof desktopDaemonStateSchema>;
