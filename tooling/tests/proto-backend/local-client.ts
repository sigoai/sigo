import { environmentHello } from "../../../contexts/environment/src/contract.ts";
import {
  decodeDownstreamRecord,
  encodeTerminalRecords,
  TerminalRecordReader,
  type ControlRecord,
  type DownstreamRecord,
  type UpstreamRecord,
} from "../../../contexts/terminals/src/contract.ts";
import {
  TerminalService,
  WorkbenchService,
  type DiagnosticsResponse,
  type ExecProgramRequest,
  type ExecProgramResponse,
  type GetCatalogResponse,
  type PrepareRestartResponse,
  type SendInputRequest,
  type SendInputResponse,
  type StatusResponse,
  createDaemonRpcClient,
  encodeOpenHeader,
  EnvironmentService,
  type DaemonRpcClient,
  type HelloResponse,
  type MessageInit,
  type RpcCallOptions,
} from "../../../packages/daemon-protocol/src/index.ts";
import {
  openLocalSession,
  type Session,
  type Stream,
} from "../../../packages/secure-channel/src/index.ts";
import { rustDaemonSocketPath } from "../host-daemon-fixture.ts";
import { createUnixSocketCarrier } from "./unix-socket-carrier.ts";

/** Canonical mux `OpenHeader.method` for raw binary terminal records streams (ADR-0072). */
export const TERMINAL_RECORDS_MUX_METHOD = "/sigo.terminals.v1.TerminalService/Records";

export const DEFAULT_PROTO_PROTOCOL_VERSIONS: readonly number[] =
  environmentHello("sigo-tests").protocolVersion;

export interface ProtoRecordsChannel {
  records: DownstreamRecord[];
  readonly closed: Promise<void>;
  send(...upstream: UpstreamRecord[]): void;
  output(mountId: number): Buffer;
  control(mountId: number, takeId: number, timeout?: number): Promise<ControlRecord>;
  close(): void;
}

export interface ConnectProtoLocalDaemonOptions {
  readonly socketPath?: string;
  readonly connectTimeoutMs?: number;
  readonly appVersion?: string;
  readonly defaultFeatures?: readonly string[];
}

export interface ProtoHelloOptions {
  readonly protocolVersions?: readonly number[];
  readonly appVersion?: string;
  readonly features?: readonly string[];
  readonly callOptions?: RpcCallOptions;
}

export interface ProtoLocalDaemonClient {
  readonly stateDirectory: string;
  readonly socketPath: string;
  readonly session: Session;
  readonly rpc: DaemonRpcClient;
  hello(options?: ProtoHelloOptions): Promise<HelloResponse>;
  status(options?: RpcCallOptions): Promise<StatusResponse>;
  diagnostics(options?: RpcCallOptions): Promise<DiagnosticsResponse>;
  listCatalog(options?: RpcCallOptions): Promise<GetCatalogResponse>;
  sendInput(
    request: MessageInit<SendInputRequest>,
    options?: RpcCallOptions,
  ): Promise<SendInputResponse>;
  execProgram(
    request: MessageInit<ExecProgramRequest>,
    options?: RpcCallOptions,
  ): Promise<ExecProgramResponse>;
  prepareRestart(
    nextExecutable?: string,
    options?: RpcCallOptions,
  ): Promise<PrepareRestartResponse>;
  openTerminalRecords(options?: { readonly onClose?: () => void }): Promise<ProtoRecordsChannel>;
  close(): void;
}

export function wrapMuxStreamAsRecordsChannel(
  stream: Stream,
  onClose?: () => void,
): ProtoRecordsChannel {
  const reader = new TerminalRecordReader(decodeDownstreamRecord);
  const records: DownstreamRecord[] = [];
  const waiters = new Set<() => void>();
  let sendChain = Promise.resolve();
  let isClosed = false;

  function wakeWaiters(): void {
    for (const wake of waiters) wake();
  }

  function receive(bytes: Uint8Array): void {
    records.push(...reader.push(bytes));
    wakeWaiters();
  }

  const closed = (async () => {
    try {
      for await (const chunk of stream.messages) {
        receive(chunk);
      }
    } catch {
      // Stream reset or daemon closed the connection.
    } finally {
      isClosed = true;
      wakeWaiters();
      onClose?.();
    }
  })();

  return {
    records,
    closed,
    send(...upstream) {
      if (isClosed) return;
      const bytes = new Uint8Array(encodeTerminalRecords(upstream));
      sendChain = sendChain
        .then(() => stream.send(bytes))
        .catch(() => {
          // Stream closed while sending; caller observes closure via `closed`.
        });
    },
    output(mountId) {
      return Buffer.concat(
        records.flatMap((record) =>
          record.kind === "output" && record.mountId === mountId ? [record.data] : [],
        ),
      );
    },
    control(mountId, takeId, timeout = 10_000) {
      const find = () =>
        records.find(
          (record): record is ControlRecord =>
            record.kind === "control" && record.mountId === mountId && record.takeId === takeId,
        );
      return new Promise((resolve, reject) => {
        const check = () => {
          const found = find();
          if (!found) return;
          clearTimeout(timer);
          waiters.delete(check);
          resolve(found);
        };
        const timer = setTimeout(() => {
          waiters.delete(check);
          reject(new Error(`Timed out waiting for control receipt (${mountId}:${takeId}).`));
        }, timeout);
        waiters.add(check);
        check();
      });
    },
    close() {
      isClosed = true;
      stream.reset();
      onClose?.();
    },
  };
}

/**
 * Connect directly to a local Rust Host daemon over its owner-only Unix domain socket
 * (plaintext `sigo-channel` mux authorized by OS peer credentials + process start time).
 */
export async function connectProtoLocalDaemon(
  stateDirectory: string,
  options: ConnectProtoLocalDaemonOptions = {},
): Promise<ProtoLocalDaemonClient> {
  const socketPath = options.socketPath ?? rustDaemonSocketPath(stateDirectory);
  const carrier = createUnixSocketCarrier(socketPath, {
    ...(options.connectTimeoutMs !== undefined && { connectTimeoutMs: options.connectTimeoutMs }),
  });
  const session = await openLocalSession(carrier, "initiator");
  const rpc = createDaemonRpcClient(session);
  const defaultAppVersion = options.appVersion ?? "0.0.0-test";
  const defaultFeatures = [...(options.defaultFeatures ?? [])];

  return {
    stateDirectory,
    socketPath,
    session,
    rpc,
    hello(helloOptions = {}) {
      return rpc.unary(
        EnvironmentService.method.hello,
        {
          protocolVersions: [...(helloOptions.protocolVersions ?? DEFAULT_PROTO_PROTOCOL_VERSIONS)],
          appVersion: helloOptions.appVersion ?? defaultAppVersion,
          features: [...(helloOptions.features ?? defaultFeatures)],
        },
        helloOptions.callOptions,
      );
    },
    status(callOptions) {
      return rpc.unary(EnvironmentService.method.status, {}, callOptions);
    },
    diagnostics(callOptions) {
      return rpc.unary(EnvironmentService.method.diagnostics, {}, callOptions);
    },
    listCatalog(callOptions) {
      return rpc.unary(WorkbenchService.method.getCatalog, {}, callOptions);
    },
    sendInput(request, callOptions) {
      return rpc.unary(TerminalService.method.sendInput, request, callOptions);
    },
    execProgram(request, callOptions) {
      return rpc.unary(TerminalService.method.execProgram, request, callOptions);
    },
    prepareRestart(nextExecutable = "", callOptions) {
      return rpc.unary(EnvironmentService.method.prepareRestart, { nextExecutable }, callOptions);
    },
    async openTerminalRecords(streamOptions) {
      const metadata = encodeOpenHeader({
        method: TERMINAL_RECORDS_MUX_METHOD,
        deadlineMs: 0,
        traceId: "",
      });
      const stream = session.openStream({
        priority: "interactive-terminal",
        compressible: false,
        metadata,
      });
      return wrapMuxStreamAsRecordsChannel(stream, streamOptions?.onClose);
    },
    close() {
      rpc.dispose();
      session.close();
    },
  };
}

/**
 * Open a standalone local terminal records channel over the Rust daemon Unix socket mux.
 * Closing the returned channel closes its underlying Unix socket session cleanly.
 */
export async function openProtoLocalRecordsChannel(
  stateDirectory: string,
  options?: ConnectProtoLocalDaemonOptions,
): Promise<ProtoRecordsChannel> {
  const client = await connectProtoLocalDaemon(stateDirectory, options);
  try {
    return await client.openTerminalRecords({
      onClose: () => client.close(),
    });
  } catch (error) {
    client.close();
    throw error;
  }
}
