import { createFilesClient } from "../../../contexts/files/src/client/files-rpc.ts";
import type { FilesChannelEndReason } from "../../../contexts/files/src/contract.ts";
import {
  createDaemonRpcClient,
  FilesService,
  isDaemonRpcError,
  StatusCode,
} from "../../../packages/daemon-protocol/src/index.ts";
import type { Session } from "../../../packages/secure-channel/src/index.ts";
import type { TestFilesChannel } from "../files-channel.ts";
import { connectProtoLocalDaemon } from "./local-client.ts";
import { decodeProtoOwnerCookie, type ProtoBackendRegistry } from "./registry.ts";

function isSession(value: unknown): value is Session {
  return (
    typeof value === "object" &&
    value !== null &&
    "openStream" in value &&
    typeof value.openStream === "function" &&
    "closed" in value
  );
}

function wrapProtoFilesSession(session: Session, closeSession: boolean): TestFilesChannel {
  let endReason: FilesChannelEndReason | undefined;
  let resolved = false;
  let resolveEnded!: (reason: FilesChannelEndReason | "closed") => void;
  const ended = new Promise<FilesChannelEndReason | "closed">((resolve) => {
    resolveEnded = resolve;
  });

  function finish(): void {
    if (resolved) return;
    resolved = true;
    resolveEnded(endReason ?? "closed");
  }

  void session.closed.then(finish, finish);

  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  const client = createFilesClient({
    rpc,
    onEnd(reason) {
      endReason = reason;
    },
  });

  return {
    client,
    ended,
    close() {
      client.dispose();
      rpc.dispose();
      if (closeSession) session.close();
      finish();
    },
  };
}

/**
 * Open a Protobuf `FilesService` channel directly over the Rust daemon's local Unix socket mux
 * (matching Desktop's Unix socket architecture under ADR-0072).
 */
export async function openProtoUnixFilesChannel(
  stateDirectory: string,
): Promise<{ status: number; channel?: TestFilesChannel }> {
  const local = await connectProtoLocalDaemon(stateDirectory);
  try {
    await local.rpc.unary(FilesService.method.filesHello, {});
  } catch {
    local.close();
    return { status: 403 };
  }
  const channel = wrapProtoFilesSession(local.session, true);
  return {
    status: 200,
    channel: {
      client: channel.client,
      ended: channel.ended,
      close() {
        channel.close();
        local.close();
      },
    },
  };
}

/**
 * Register SIGO-844 Files Protobuf channel openers (loopback WebSocket mux + Relay Noise NK mux)
 * on `defaultProtoBackendRegistry` (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoFilesChannels(registry: ProtoBackendRegistry): void {
  registry.setFilesChannelOpeners({
    async loopback(_origin, cookie) {
      const stateDir = decodeProtoOwnerCookie(cookie);
      if (!stateDir) {
        return { status: 403 };
      }
      const client = await connectProtoLocalDaemon(stateDir);
      const probeRpc = createDaemonRpcClient(client.session, { acceptServerStreams: false });
      try {
        await probeRpc.unary(FilesService.method.filesHello, {});
      } catch (error) {
        probeRpc.dispose();
        client.close();
        if (isDaemonRpcError(error) && error.status === StatusCode.UNAUTHENTICATED) {
          return { status: 401 };
        }
        return { status: 403 };
      }
      probeRpc.dispose();
      return { status: 200, channel: wrapProtoFilesSession(client.session, true) };
    },

    async relay(_target, _device, rawSession) {
      if (!isSession(rawSession)) {
        return { status: 401 };
      }
      const probeRpc = createDaemonRpcClient(rawSession, { acceptServerStreams: false });
      try {
        await probeRpc.unary(FilesService.method.filesHello, {}, { deadlineMs: 10_000 });
      } catch (error) {
        probeRpc.dispose();
        if (isDaemonRpcError(error)) {
          if (error.status === StatusCode.UNAUTHENTICATED) return { status: 401 };
          if (error.status === StatusCode.PERMISSION_DENIED) return { status: 403 };
        }
        return { status: 401 };
      }
      probeRpc.dispose();
      return { status: 200, channel: wrapProtoFilesSession(rawSession, false) };
    },
  });
}
