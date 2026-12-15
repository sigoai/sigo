import {
  CONTROL_DENIED_DOMAIN_CODE,
  CORE_UNAVAILABLE_DOMAIN_CODE,
  createDaemonRpcClient,
  INVALID_REQUEST_DOMAIN_CODE,
  isDaemonRpcError,
  OUTCOME_UNKNOWN_DOMAIN_CODE,
  StatusCode,
  TERMINAL_UNAVAILABLE_DOMAIN_CODE,
  TerminalDirectoryService,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";
import { createLoopbackChannelCarrier } from "@sigo/relay/channel-client";
import { openLocalSession } from "@sigo/secure-channel";
import {
  terminalDirectorySchema,
  type TerminalDirectory,
  type TerminalReference,
} from "@sigo/terminals/contract";
import { HTTPError, type NormalizedOptions } from "ky";

import { pageOrigin } from "../account/page-location.ts";
import { readDesktopBridge } from "../desktop/desktop-workbench.ts";
import { LocalOwnerRequired } from "./channel-port.ts";
import { DAEMON_PROTOCOL } from "./daemon-protocol.ts";
import { ensureLocalProtocolReady, type EnvironmentClient } from "./environment-api.ts";

function syntheticHttpError(
  path: string,
  status: number,
  body: Record<string, unknown>,
): HTTPError {
  const url = new URL(path, pageOrigin()).href;
  const request = new Request(url, { method: "POST" });
  const response = Response.json(body, { status });
  const options: NormalizedOptions = {
    method: "POST",
    credentials: "same-origin",
    retry: {
      limit: 0,
      methods: [],
      statusCodes: [],
      afterStatusCodes: [],
      maxRetryAfter: Number.POSITIVE_INFINITY,
      backoffLimit: Number.POSITIVE_INFINITY,
      delay: () => 0,
    },
    prefixUrl: "",
    context: {},
    onDownloadProgress: undefined,
    onUploadProgress: undefined,
  };
  return new HTTPError(response, request, options);
}

/** True when this Web client should route TerminalDirectory RPCs over the local Rust Protobuf mux. */
export function shouldUseProtoLocalTerminalDirectory(
  client: EnvironmentClient | undefined,
): boolean {
  return DAEMON_PROTOCOL === "proto" && client?.target.via === "local" && !readDesktopBridge();
}

async function withLocalProtoRpc<T>(
  run: (rpc: DaemonRpcClient) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  await ensureLocalProtocolReady(signal);
  const carrier = createLoopbackChannelCarrier(
    new URL(pageOrigin()),
    signal ?? new AbortController().signal,
  );
  const session = await openLocalSession(carrier, "initiator");
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    return await run(rpc);
  } finally {
    rpc.dispose();
    session.close();
  }
}

export async function readProtoLocalTerminalDirectory(
  refresh = false,
  signal?: AbortSignal,
): Promise<TerminalDirectory> {
  const { decodeProtoEnvironmentDirectory } = await import("@sigo/environment/proto-hello");
  return withLocalProtoRpc(async (rpc) => {
    try {
      const resp = await rpc.unary(
        TerminalDirectoryService.method.listDirectory,
        { refresh },
        { ...(signal && { signal }), deadlineMs: 15_000 },
      );
      if (!resp.directory) {
        throw syntheticHttpError("/api/terminals", 503, { error: CORE_UNAVAILABLE_DOMAIN_CODE });
      }
      return terminalDirectorySchema.parse(decodeProtoEnvironmentDirectory(resp.directory));
    } catch (error) {
      if (isDaemonRpcError(error)) {
        if (
          error.status === StatusCode.PERMISSION_DENIED ||
          error.status === StatusCode.UNAUTHENTICATED
        ) {
          throw new LocalOwnerRequired();
        }
        throw syntheticHttpError("/api/terminals", 503, {
          error: error.domainCode || CORE_UNAVAILABLE_DOMAIN_CODE,
        });
      }
      throw error;
    }
  }, signal);
}

export async function rerunProtoLocalTerminal(
  reference: TerminalReference,
  signal?: AbortSignal,
): Promise<string> {
  return withLocalProtoRpc(async (rpc) => {
    try {
      const resp = await rpc.unary(
        TerminalDirectoryService.method.rerunTerminal,
        { reference },
        { ...(signal && { signal }), deadlineMs: 20_000 },
      );
      return resp.address;
    } catch (error) {
      if (isDaemonRpcError(error)) {
        if (
          error.domainCode === OUTCOME_UNKNOWN_DOMAIN_CODE ||
          error.status === StatusCode.DEADLINE_EXCEEDED
        ) {
          throw syntheticHttpError("/api/terminal/rerun", 504, {
            error: OUTCOME_UNKNOWN_DOMAIN_CODE,
            outcomeUnknown: true,
          });
        }
        if (
          error.domainCode === CONTROL_DENIED_DOMAIN_CODE ||
          error.status === StatusCode.PERMISSION_DENIED
        ) {
          throw syntheticHttpError("/api/terminal/rerun", 403, {
            error: error.domainCode || CONTROL_DENIED_DOMAIN_CODE,
          });
        }
        if (
          error.domainCode === TERMINAL_UNAVAILABLE_DOMAIN_CODE ||
          error.status === StatusCode.NOT_FOUND
        ) {
          throw syntheticHttpError("/api/terminal/rerun", 404, {
            error: TERMINAL_UNAVAILABLE_DOMAIN_CODE,
          });
        }
        if (
          error.domainCode === INVALID_REQUEST_DOMAIN_CODE ||
          error.status === StatusCode.INVALID_ARGUMENT
        ) {
          throw syntheticHttpError("/api/terminal/rerun", 400, {
            error: INVALID_REQUEST_DOMAIN_CODE,
          });
        }
        throw syntheticHttpError("/api/terminal/rerun", 503, {
          error: error.domainCode || CORE_UNAVAILABLE_DOMAIN_CODE,
        });
      }
      throw error;
    }
  }, signal);
}

export async function readProtoLocalFinishedScreen(
  reference: TerminalReference,
  signal: AbortSignal,
): Promise<string | null> {
  return withLocalProtoRpc(async (rpc) => {
    try {
      const resp = await rpc.unary(
        TerminalDirectoryService.method.readFinishedScreen,
        { reference },
        { signal, deadlineMs: 15_000 },
      );
      return resp.text;
    } catch (error) {
      if (
        isDaemonRpcError(error) &&
        (error.domainCode === TERMINAL_UNAVAILABLE_DOMAIN_CODE ||
          error.status === StatusCode.NOT_FOUND)
      ) {
        return null;
      }
      if (isDaemonRpcError(error)) {
        throw syntheticHttpError("/api/terminal/snapshot", 503, {
          error: error.domainCode || CORE_UNAVAILABLE_DOMAIN_CODE,
        });
      }
      throw error;
    }
  }, signal);
}

export async function readProtoLocalTerminalPreviews(
  references: readonly TerminalReference[],
  lines: number | undefined,
  signal: AbortSignal,
): Promise<Record<string, string>> {
  return withLocalProtoRpc(async (rpc) => {
    const resp = await rpc.unary(
      TerminalDirectoryService.method.readTerminalPreviews,
      {
        references: [...references],
        ...(lines !== undefined && { lines }),
      },
      { signal, deadlineMs: 15_000 },
    );
    return { ...resp.previews };
  }, signal);
}

export async function* streamProtoLocalTerminalPreviews(
  references: readonly TerminalReference[],
  lines: number | undefined,
  signal: AbortSignal,
): AsyncGenerator<Record<string, string>, void, undefined> {
  await ensureLocalProtocolReady(signal);
  const carrier = createLoopbackChannelCarrier(new URL(pageOrigin()), signal);
  const session = await openLocalSession(carrier, "initiator");
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  let current: Record<string, string> = {};
  try {
    for await (const frame of rpc.serverStream(
      TerminalDirectoryService.method.streamTerminalPreviews,
      {
        references: [...references],
        ...(lines !== undefined && { lines }),
      },
      { signal, priority: "metadata" },
    )) {
      if (frame.event.case === "snapshot") {
        current = { ...frame.event.value.previews };
        yield { ...current };
      } else if (frame.event.case === "delta") {
        const next = { ...current };
        for (const removed of frame.event.value.removes) delete next[removed];
        for (const [k, v] of Object.entries(frame.event.value.upserts)) next[k] = v;
        current = next;
        yield { ...current };
      }
    }
  } finally {
    rpc.dispose();
    session.close();
  }
}
