import type { TerminalReference } from "#test-fixtures/terminals-contract";

import type { FilesChannelClient } from "../../contexts/files/src/client.ts";
import type { FilesChannelEndReason } from "../../contexts/files/src/contract.ts";
import type {
  EnvironmentTarget,
  TestDevice,
  TestEnvironmentChannel,
} from "./environment-client.ts";
import { defaultProtoBackendRegistry } from "./proto-backend/index.ts";

// Node-side Files channel test helpers across loopback WebSocket and Relay Secure channel (ADR-0038, ADR-0072).

export interface TestFilesChannel {
  readonly client: FilesChannelClient;
  readonly ended: Promise<FilesChannelEndReason | "closed">;
  close(): void;
}

/** Open a Files channel over Host daemon's loopback WebSocket listener. */
export async function openLoopbackFilesChannel(
  origin: string,
  cookie: string | undefined,
  options?: { readonly originHeader?: string; readonly protocol?: string },
): Promise<{ status: number; channel?: TestFilesChannel }> {
  return (await defaultProtoBackendRegistry.openLoopbackFiles(origin, cookie, options)) as {
    status: number;
    channel?: TestFilesChannel;
  };
}

/** Open a Files stream over a Secure channel carried by Relay. */
export async function openRelayFilesChannel(
  target: EnvironmentTarget,
  device: TestDevice | null,
  session: TestEnvironmentChannel | null,
  proof?: unknown,
): Promise<{ status: number; channel?: TestFilesChannel }> {
  return (await defaultProtoBackendRegistry.openRelayFiles(target, device, session, proof)) as {
    status: number;
    channel?: TestFilesChannel;
  };
}

/** Verify standard Files channel assertions against a fixture repo terminal reference. */
export async function verifyFilesChannelBasics(
  channel: TestFilesChannel,
  reference: TerminalReference,
): Promise<{
  readonly rootHandle: string;
  readonly rootName: string;
  readonly branch: string | null;
}> {
  const root = await channel.client.openRoot(reference);
  return { rootHandle: root.handle, rootName: root.name, branch: root.branch };
}
