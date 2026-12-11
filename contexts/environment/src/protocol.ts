import { oc, type ContractProcedure, type ErrorMap, type Meta } from "@orpc/contract";
import { z } from "zod";

import { hostDaemonStatusSchema } from "./contract.ts";

export const ENVIRONMENT_HELLO_PATH = "/api/protocol/hello";
export const ENVIRONMENT_RPC_PATH = "/rpc";
export const ENVIRONMENT_HELLO_MAX_BYTES = 4096;
export const OWNER_DEVICE_COMMAND_FEATURE = "owner-device-command";
export const HOST_DAEMON_DIAGNOSTICS_FEATURE = "host-daemon-diagnostics";

export const hostDaemonDiagnosticsSchema: z.ZodObject<
  {
    core: z.ZodObject<
      {
        state: z.ZodEnum<{
          reachable: "reachable";
          not_found: "not_found";
          unreachable: "unreachable";
          unknown: "unknown";
        }>;
        source: z.ZodNullable<
          z.ZodEnum<{ explicit: "explicit"; selected: "selected"; scanned: "scanned" }>
        >;
      },
      z.core.$strict
    >;
    relay: z.ZodEnum<{
      connected: "connected";
      disconnected: "disconnected";
      unconfigured: "unconfigured";
      unknown: "unknown";
    }>;
  },
  z.core.$strict
> = z.strictObject({
  core: z.strictObject({
    state: z.enum(["reachable", "not_found", "unreachable", "unknown"]),
    source: z.enum(["explicit", "selected", "scanned"]).nullable(),
  }),
  relay: z.enum(["connected", "disconnected", "unconfigured", "unknown"]),
});
export type HostDaemonDiagnostics = z.infer<typeof hostDaemonDiagnosticsSchema>;

const version = z.number().int().min(1).max(65535);
const features: z.ZodArray<z.ZodString> = z
  .array(z.string().regex(/^[a-z][a-z0-9-]{0,63}$/))
  .max(32);

export const environmentHelloSchema: z.ZodObject<{
  protocolVersion: z.ZodArray<z.ZodNumber>;
  appVersion: z.ZodString;
  features: typeof features;
}> = z.object({
  protocolVersion: z.array(version).min(1).max(16),
  appVersion: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.+-]{0,79}$/),
  features,
});
export type EnvironmentHello = z.infer<typeof environmentHelloSchema>;

const compatible: z.ZodObject<{
  kind: z.ZodLiteral<"compatible">;
  protocolVersion: z.ZodNumber;
  features: typeof features;
}> = z.object({
  kind: z.literal("compatible"),
  protocolVersion: version,
  features,
});
const incompatible: z.ZodObject<{
  kind: z.ZodLiteral<"incompatible">;
  action: z.ZodEnum<{ update_client: "update_client"; update_daemon: "update_daemon" }>;
}> = z.object({
  kind: z.literal("incompatible"),
  action: z.enum(["update_client", "update_daemon"]),
});
export type EnvironmentProtocol = z.infer<typeof compatible>;
export type EnvironmentUpdateAction = z.infer<typeof incompatible>["action"];
type Negotiation = EnvironmentProtocol | z.infer<typeof incompatible>;
const negotiation: z.ZodDiscriminatedUnion<[typeof compatible, typeof incompatible], "kind"> =
  z.discriminatedUnion("kind", [compatible, incompatible]);

export const environmentHelloReplySchema: z.ZodObject<{
  daemon: typeof environmentHelloSchema;
  result: typeof negotiation;
}> = z.object({ daemon: environmentHelloSchema, result: negotiation });
export type EnvironmentHelloReply = z.infer<typeof environmentHelloReplySchema>;

/** The application identifies its build separately from wire compatibility. */
export function environmentHello(appVersion: string): EnvironmentHello {
  return { appVersion, protocolVersion: [1], features: [] };
}

export function negotiateEnvironmentProtocol(
  client: EnvironmentHello,
  daemon: EnvironmentHello,
): Negotiation {
  const common = client.protocolVersion.filter((candidate) =>
    daemon.protocolVersion.includes(candidate),
  );
  if (common.length === 0) {
    return {
      kind: "incompatible",
      action:
        Math.max(...client.protocolVersion) < Math.max(...daemon.protocolVersion)
          ? "update_client"
          : "update_daemon",
    };
  }
  return {
    kind: "compatible",
    protocolVersion: Math.max(...common),
    features: [
      ...new Set(client.features.filter((feature) => daemon.features.includes(feature))),
    ].sort(),
  };
}

const status: z.ZodLazy<typeof hostDaemonStatusSchema> = z.lazy(() => hostDaemonStatusSchema);

type EnvironmentRpcContract = {
  hello: ContractProcedure<
    typeof environmentHelloSchema,
    typeof environmentHelloReplySchema,
    ErrorMap,
    Meta
  >;
  status: ContractProcedure<z.ZodUndefined, typeof status, ErrorMap, Meta>;
  diagnostics: ContractProcedure<
    z.ZodUndefined,
    typeof hostDaemonDiagnosticsSchema,
    ErrorMap,
    Meta
  >;
};

export const environmentRpcContract: EnvironmentRpcContract = {
  hello: oc.errors({}).input(environmentHelloSchema).output(environmentHelloReplySchema),
  status: oc.errors({}).input(z.undefined()).output(status),
  diagnostics: oc.errors({}).input(z.undefined()).output(hostDaemonDiagnosticsSchema),
};
