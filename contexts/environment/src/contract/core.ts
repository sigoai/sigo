import { z } from "zod";

/** Maximum length of a core socket path; absolute-path checks live in `/server` (dependent on Node path rules). */
export const MAX_CORE_SOCKET_PATH = 4096;

export const coreSocketSchema: z.ZodString = z.string().min(1).max(MAX_CORE_SOCKET_PATH);

/** Where core sockets come from: explicit is HC_SOCKET (or caller-pinned list), selected is a saved choice, scanned is local scan. */
export const coreSourceSchema: z.ZodObject<{
  kind: z.ZodEnum<{ explicit: "explicit"; selected: "selected"; scanned: "scanned" }>;
  sockets: z.ZodArray<z.ZodString>;
}> = z.object({
  kind: z.enum(["explicit", "selected", "scanned"]),
  sockets: z.array(coreSocketSchema),
});
export type CoreSource = z.infer<typeof coreSourceSchema>;

/** Single reachability check: includes coreIds for each core when reachable. */
export const coreReportSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      source: typeof coreSourceSchema;
      state: z.ZodLiteral<"reachable">;
      coreIds: z.ZodArray<z.ZodString>;
    }>,
    z.ZodObject<{ source: typeof coreSourceSchema; state: z.ZodLiteral<"unreachable"> }>,
  ],
  "state"
> = z.discriminatedUnion("state", [
  z.object({
    source: coreSourceSchema,
    state: z.literal("reachable"),
    coreIds: z.array(z.string()),
  }),
  z.object({ source: coreSourceSchema, state: z.literal("unreachable") }),
]);
export type CoreReport = z.infer<typeof coreReportSchema>;

/**
 * A configured `hc machine` target (SIGO-200): the local core connects over SSH to a core on another machine.
 * `id` is the remote core's permanent identity, paired with `name` (local core's alias and address prefix) for routing and deduplication.
 * `state` mirrors core's `connecting` / `connected` / `needs_login` / `unreachable`; `since_ms` is the disconnect timestamp when offline.
 */
export const coreMachineSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  state: z.ZodString;
  since_ms: z.ZodDefault<z.ZodNullable<z.ZodNumber>>;
  why: z.ZodDefault<z.ZodNullable<z.ZodString>>;
  host: z.ZodDefault<z.ZodNullable<z.ZodString>>;
  version: z.ZodDefault<z.ZodNullable<z.ZodString>>;
}> = z.object({
  id: z.string().min(1).max(256),
  name: z.string().min(1).max(256),
  state: z.string().min(1).max(32),
  since_ms: z.number().int().nonnegative().nullable().default(null),
  why: z.string().max(4096).nullable().default(null),
  host: z.string().max(256).nullable().default(null),
  version: z.string().max(64).nullable().default(null),
});
export type CoreMachine = z.infer<typeof coreMachineSchema>;

/** Whether the target is online: only `connected` supports reading/writing layout, starting terminals, and reading the directory. */
export function machineConnected(machine: Pick<CoreMachine, "state">): boolean {
  return machine.state === "connected";
}

/** Locally scanned core candidate: includes coreId and terminal count when reachable. */
export const coreCandidateSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      socket: z.ZodString;
      state: z.ZodLiteral<"reachable">;
      coreId: z.ZodString;
      terminals: z.ZodNumber;
    }>,
    z.ZodObject<{ socket: z.ZodString; state: z.ZodLiteral<"unreachable"> }>,
  ],
  "state"
> = z.discriminatedUnion("state", [
  z.object({
    socket: coreSocketSchema,
    state: z.literal("reachable"),
    coreId: z.string(),
    terminals: z.number().int().nonnegative(),
  }),
  z.object({ socket: coreSocketSchema, state: z.literal("unreachable") }),
]);
export type CoreCandidate = z.infer<typeof coreCandidateSchema>;

/**
 * Display name for a core derived from its socket filename: `default.sock` displays as "Default core".
 * Used to disambiguate same-named Spaces and candidates when a Computer has multiple cores; UI never exposes coreId.
 */
export function coreDisplayName(socket: string): string {
  const filename = socket.startsWith("\\\\.\\pipe\\")
    ? socket.slice("\\\\.\\pipe\\".length).replace(/^herdr-core-[a-z0-9]*-/i, "")
    : socket.split("/").at(-1);
  const name = filename?.replace(/\.sock$/, "") || socket;
  return name === "default" ? "Default core" : name;
}
