import { z } from "zod";

import { issueLocalOwnerToken, readLocalCredential } from "#test-fixtures/access-server";
import { AccountApi } from "#test-fixtures/accounts-client";
import { terminalDirectorySchema, type TerminalDirectory } from "#test-fixtures/terminals-contract";

import { beginGrantEnrollment } from "../../contexts/environment/src/client/device-enrollment.ts";
import { decodeProtoEnvironmentDirectory } from "../../contexts/environment/src/client/proto-stream.ts";
import {
  createCertifiedChannelConnector,
  openRelayCarrier,
} from "../../contexts/relay/src/channel-client.ts";
import {
  createDaemonRpcClient,
  encodeOpenHeader,
  METHOD_TERMINAL_RECORDS,
  TerminalDirectoryService,
} from "../../packages/daemon-protocol/src/index.ts";
import type { Session } from "../../packages/secure-channel/src/index.ts";
import { createDevice, type TestDevice } from "../tests/environment-client.ts";
import { connectProtoLoopbackDaemon } from "../tests/proto-backend/local-owner.ts";

/** Terminal records channel (ADR-0028): downstream record bytes (chunks are not record-aligned) and upstream messages. */
export interface RecordsLink {
  chunks: AsyncIterable<Uint8Array>;
  send(message: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): void;
}

export interface Connection {
  listDirectory(signal: AbortSignal): Promise<TerminalDirectory>;
  /** Open the terminal records channel (via Relay or loopback WebSocket). */
  records(signal: AbortSignal): Promise<RecordsLink>;
}

// Node's WebSocket supports headers; the DOM constructor type only declares protocols.
const Socket = WebSocket as unknown as new (
  url: URL,
  options: { protocols: string[]; headers: Record<string, string> },
) => WebSocket;

function sessionConnection(session: Session): Connection {
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  return {
    async listDirectory(signal) {
      const response = await rpc.unary(
        TerminalDirectoryService.method.listDirectory,
        { refresh: false },
        { signal },
      );
      if (!response.directory) throw new Error("The Environment returned no terminal directory.");
      return terminalDirectorySchema.parse(decodeProtoEnvironmentDirectory(response.directory));
    },
    async records(recordsSignal) {
      recordsSignal.throwIfAborted();
      const stream = session.openStream({
        priority: "interactive-terminal",
        compressible: false,
        metadata: encodeOpenHeader({
          method: METHOD_TERMINAL_RECORDS,
          deadlineMs: 0,
          traceId: "",
        }),
      });
      const close = () => stream.reset();
      recordsSignal.addEventListener("abort", close, { once: true });
      return {
        chunks: stream.messages,
        send: (message) => stream.send(message),
        close: () => {
          recordsSignal.removeEventListener("abort", close);
          close();
        },
      };
    },
  };
}

/** `relay` is the Relay origin from the Service's discovery document (ADR-0040); Account calls stay on `account.service`. */
export function relayClient(
  account: AccountApi,
  target: { relay: URL; environmentId: string; pin: string; webOrigin: string },
) {
  return async (device: TestDevice, signal: AbortSignal, requireGrant: boolean) => {
    const credential = await account.readAccountToken(signal);
    const directory = await account.readEnvironments(signal);
    const certificate = directory.environments.find(
      ({ id }) => id === target.environmentId,
    )?.channelKeyCertificate;
    if (!certificate) throw new Error("Missing Environment channel certificate.");
    let requestedGrant = false;
    const connect = createCertifiedChannelConnector({
      environmentId: target.environmentId,
      identityPin: target.pin,
      certificate,
      device,
      carrier(active) {
        return openRelayCarrier(
          target.relay,
          target.environmentId,
          credential,
          active,
          (url, protocols) => new Socket(url, { protocols, headers: { Origin: target.webOrigin } }),
        ).carrier;
      },
      ...(requireGrant && {
        enrollment: (active: AbortSignal) =>
          beginGrantEnrollment(
            {
              key: device.key,
              pin: target.pin,
              async sha256(bytes) {
                return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
              },
              async issueGrant(key, grantSignal) {
                requestedGrant = true;
                return account.requestBootstrapGrant(target.environmentId, key, grantSignal);
              },
              label: { name: "Sigo relay benchmark", kind: "computer" },
            },
            active,
          ),
      }),
    });
    const { session, approval } = await connect(undefined, signal);
    await approval;
    if (requireGrant && !requestedGrant)
      throw new Error("First connection did not request a grant.");
    return sessionConnection(session);
  };
}

export async function loopbackClient(
  origin: string,
  directory: string,
  signal: AbortSignal,
): Promise<Connection> {
  const credential = readLocalCredential(directory);
  if (!credential) throw new Error("The isolated Host daemon has no local credential.");
  const session = await fetch(new URL("/api/local/session", origin), {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ token: issueLocalOwnerToken(credential) }),
    signal,
  });
  const cookie = session.headers.getSetCookie()[0]?.split(";")[0];
  await session.body?.cancel();
  if (!session.ok || !cookie)
    throw new Error(`Local owner session failed (HTTP ${session.status}).`);
  const daemon = await connectProtoLoopbackDaemon(origin, cookie, signal);
  return sessionConnection(daemon.session);
}

export const newDevice = createDevice;

export const probeNameSchema = z.string().regex(/^sigo-bench-[0-9a-f]{12}$/);

export async function findProbe(connection: Connection, name: string, signal: AbortSignal) {
  const directory = await connection.listDirectory(signal);
  const matches = directory.cores.flatMap(({ coreId, terminals }) =>
    terminals
      .filter((terminal) => terminal.state === "live" && terminal.name === name)
      .map(({ terminalId }) => ({ coreId, terminalId, environmentId: directory.environmentId })),
  );
  if (matches.length !== 1 || !matches[0])
    throw new Error(`Need a unique live benchmark probe: ${name}`);
  return matches[0];
}
