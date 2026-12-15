export type TestDaemonProtocol = "proto";

const PROTOCOL_GUIDE_PATH = "docs/agents/proto-test-helpers.md";

/** Test helpers always use the generated Protobuf daemon client (ADR-0072). */
export function resolveTestDaemonProtocol(): TestDaemonProtocol {
  return "proto";
}

/** Always returns true after the ADR-0072 Rust daemon cutover. */
export function isProtoTestBackend(): boolean {
  return true;
}

/**
 * Structured error thrown when a test invokes an endpoint or stream channel
 * that has not been registered on the proto test-helper registry.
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
