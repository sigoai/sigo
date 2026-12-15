export type TestDaemonProtocol = "orpc" | "proto";

const PROTOCOL_GUIDE_PATH = "docs/agents/proto-test-helpers.md";

/**
 * Resolve the active test helper daemon protocol backend.
 *
 * Precedence:
 * 1. `SIGO_TEST_DAEMON_PROTOCOL` when set and non-empty.
 * 2. `VITE_SIGO_DAEMON_PROTOCOL` when set and non-empty (so Browser/Desktop lanes
 *    overriding `VITE_SIGO_DAEMON_PROTOCOL` automatically switch test helpers too).
 * 3. Default `"proto"` (ADR-0072, SIGO-873); `"orpc"` remains explicit opt-out until SIGO-874.
 */
export function resolveTestDaemonProtocol(
  env: Readonly<Record<string, string | undefined>> = process.env,
): TestDaemonProtocol {
  const explicit = env.SIGO_TEST_DAEMON_PROTOCOL?.trim();
  const raw = explicit || env.VITE_SIGO_DAEMON_PROTOCOL?.trim() || "proto";
  if (raw === "orpc" || raw === "proto") return raw;
  const source = explicit ? "SIGO_TEST_DAEMON_PROTOCOL" : "VITE_SIGO_DAEMON_PROTOCOL";
  throw new Error(`Invalid ${source}=${JSON.stringify(raw)}. Expected "orpc" or "proto".`);
}

/** Return true when test helpers should route through the generated Protobuf daemon client. */
export function isProtoTestBackend(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return resolveTestDaemonProtocol(env) === "proto";
}

/**
 * Structured error thrown in `proto` mode when a test invokes an endpoint or stream channel
 * whose Rust capability slice has not registered a proto test-helper handler yet.
 */
export class ProtoBackendNotImplementedError extends Error {
  readonly surface: string;
  readonly target: string;

  constructor(surface: string, target: string) {
    super(
      `Proto test helper backend does not implement ${surface} (${target}) yet. ` +
        `Register the slice handler under tooling/tests/proto-backend/ (see ${PROTOCOL_GUIDE_PATH}).`,
    );
    this.name = "ProtoBackendNotImplementedError";
    this.surface = surface;
    this.target = target;
  }
}
