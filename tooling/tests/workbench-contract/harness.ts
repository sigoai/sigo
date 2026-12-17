// Skeleton for Workbench API contract tests: a single suite of cases (cases.ts), parameterized by transport x identity.
// To add a transport or identity, just write a `WorkbenchTransport` adapter and register it in workbench-contract.spec.ts without touching cases.
// The adapter authenticates the transport and returns the Environment response. Cases assert status and stream behavior.
import type { Browser } from "@playwright/test";

import type { ControlHolder } from "../../../contexts/terminals/src/contract.ts";
import type { Session } from "../../../packages/secure-channel/src/index.ts";
import type { startCore } from "../core-fixture.ts";

export type ContractCore = Awaited<ReturnType<typeof startCore>>;

/** Raw result of one POST, including a streaming body when the route permits it. */
export interface WireReply {
  response: Response;
}

/**
 * Delivers a workbench request to the Environment on the authenticated transport.
 * Desktop uses typed RPCs over the Unix socket, loopback adds local HTTP (session in Cookie), and Relay uses the Secure channel.
 */
export interface WorkbenchWire {
  post(path: string, body: string, signal: AbortSignal): Promise<WireReply>;
}

export interface ContractReply {
  status: number;
  /** Parsed JSON response body; undefined when empty. */
  body: unknown;
  /** Response headers from the Environment (Relay tunnel forwards only status and content-type; other headers are omitted). */
  headers: Headers;
}

/** An NDJSON stream: on non-200, `body` holds the error payload and `next` finishes immediately. */
export interface ContractStream {
  status: number;
  body: unknown;
  /** Next event; undefined at end of stream, throws on timeout. */
  next(timeoutMs?: number): Promise<unknown>;
  /** Read until an event matches the predicate and return it, discarding earlier events. */
  until<T>(match: (event: unknown) => event is T, timeoutMs?: number): Promise<T>;
  close(): Promise<void>;
}

/** An authenticated client: Local owner (desktop window, local browser) or a Trusted device. */
export interface WorkbenchClient {
  /** The holder seen by other viewers in control events after this side takes control. */
  readonly holder: ControlHolder;
  request(path: string, body?: object): Promise<ContractReply>;
  stream(path: string, body?: object): Promise<ContractStream>;
  /** Send a raw request body string (without device proof) to test limits such as payload size bounds. */
  requestText(path: string, text: string): Promise<ContractReply>;
}

/** A caller kind of the declarative auth policies (ADR-0081 section 4). */
export type RpcCallerKind = "local-owner" | "trusted-device" | "untrusted-device";

/** An open RPC session, for cases about the daemon RPC wire itself. */
export interface RpcCaller {
  kind: RpcCallerKind;
  session: Session;
}

/** Environment for a single run: spawns independent clients on demand against the same core. */
export interface ContractEnvironment {
  environmentId: string;
  /**
   * Open a new client (new window, tab, or device) concurrently valid alongside existing clients. `label` is the device name.
   */
  client(label: string): Promise<WorkbenchClient>;
  untrustedRequest?(path: string, body?: object): Promise<number>;
  /** Open one new session for each caller kind that this transport can carry. */
  rpcCallers(): Promise<readonly RpcCaller[]>;
  stop(): Promise<void>;
}

export interface TransportContext {
  /** Temporary root directory for this run (already exists; state directories etc. live underneath). */
  root: string;
  core: ContractCore;
  browser: Browser;
}

/** Contract case ID: transport adapters annotate deviations by ID. */
export type ContractCaseId =
  | "directory"
  | "environment-stream"
  | "inbox-stream-mark"
  | "inbox-snapshot"
  | "layout-conflict"
  | "layout-watch"
  | "create-terminal"
  | "rerun"
  | "unknown-endpoint"
  | "handoff-report"
  | "oversized-body"
  | "core-choice"
  | "host-daemon-status"
  | "owner-devices"
  | "owner-tickets"
  | "device-policy"
  | "rpc-authorization";

export interface WorkbenchTransport {
  /** Transport name, e.g., desktop protocol, loopback, Relay. */
  name: string;
  /** Identity name, e.g., Local owner, Trusted device. */
  identity: string;
  /**
   * Whether two independent clients can stay connected concurrently; otherwise provide the reason and multi-client cases skip with it.
   */
  multiClient: true | string;
  /** Independent Core sessions expected to each own one shared event subscription. */
  coreEventSessions: number;
  /**
   * Known cross-transport behavioral differences: case id -> "deviation note (follow-up ticket)". Annotated cases run under `test.fail`:
   * they pass while still divergent and report an unexpected pass once fixed as a reminder to remove the annotation.
   */
  deviations: Partial<Record<ContractCaseId, string>>;
  /** Cases that test something this transport does not have: case id -> reason. They are skipped with it. */
  notApplicable?: Partial<Record<ContractCaseId, string>>;
  start(context: TransportContext): Promise<ContractEnvironment>;
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  return text ? (JSON.parse(text) as unknown) : undefined;
}

/** Read a 200 NDJSON response body line by line. */
function streamOf(
  body: ReadableStream<Uint8Array<ArrayBuffer>>,
  abort: () => void,
): ContractStream {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  const lines: unknown[] = [];
  let done = false;
  async function next(timeoutMs = 10_000): Promise<unknown> {
    const deadline = Date.now() + timeoutMs;
    while (!lines.length && !done) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error("流在时限内没有新事件。");
      let timer: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([
        reader.read(),
        new Promise<"timeout">((resolve) => {
          timer = setTimeout(() => resolve("timeout"), left);
        }),
      ]);
      clearTimeout(timer);
      if (result === "timeout") throw new Error("流在时限内没有新事件。");
      if (result.done) {
        done = true;
        break;
      }
      pending += result.value;
      for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n")) {
        lines.push(JSON.parse(pending.slice(0, end)));
        pending = pending.slice(end + 1);
      }
    }
    return lines.shift();
  }
  return {
    status: 200,
    body: undefined,
    next,
    async until<T>(match: (event: unknown) => event is T, timeoutMs = 10_000) {
      const deadline = Date.now() + timeoutMs;
      while (true) {
        const event = await next(Math.max(1, deadline - Date.now()));
        if (event === undefined) throw new Error("流在等到目标事件之前结束。");
        if (match(event)) return event;
      }
    },
    async close() {
      done = true;
      await reader.cancel().catch(() => undefined);
      abort();
    },
  };
}

/** Shared request dispatch: one AbortController per request, aborted together when the stream closes. */
async function send(
  wire: WorkbenchWire,
  path: string,
  body: string,
): Promise<{ reply: WireReply; abort: () => void }> {
  const controller = new AbortController();
  const timeout = AbortSignal.timeout(120_000);
  const reply = await wire.post(path, body, AbortSignal.any([controller.signal, timeout]));
  return { reply, abort: () => controller.abort() };
}

async function streamReply(reply: WireReply, abort: () => void): Promise<ContractStream> {
  const { response } = reply;
  if (response.status === 200 && response.body) return streamOf(response.body, abort);
  const body = await readJson(response).catch(() => undefined);
  abort();
  return {
    status: response.status,
    body,
    next: async () => undefined,
    until: () => Promise.reject(new Error(`流没有建立：${response.status}`)),
    close: async () => undefined,
  };
}

/** Send workbench operations after the transport authenticates the caller. */
export function workbenchClient(wire: WorkbenchWire, holder: ControlHolder): WorkbenchClient {
  return {
    holder,
    async request(path, body = {}) {
      const { reply } = await send(wire, path, JSON.stringify(body));
      return {
        status: reply.response.status,
        headers: reply.response.headers,
        body: await readJson(reply.response),
      };
    },
    async stream(path, body = {}) {
      const { reply, abort } = await send(wire, path, JSON.stringify(body));
      return streamReply(reply, abort);
    },
    async requestText(path, text) {
      const { reply } = await send(wire, path, text);
      return {
        status: reply.response.status,
        headers: reply.response.headers,
        body: await readJson(reply.response),
      };
    },
  };
}
