// Skeleton for Workbench API contract tests: a single suite of cases (cases.ts), parameterized by transport x identity.
// To add a transport or identity, just write a `WorkbenchTransport` adapter and register it in workbench-contract.spec.ts without touching cases.
// The adapter is only responsible for sending a POST to the Environment and returning the Web `Response` (`WorkbenchWire`), plus how to authenticate
// (`localOwnerClient` / `trustedDeviceClient`); status codes, streams, and probe readings are all asserted in the cases.
import type { Browser } from "@playwright/test";

import type { ControlHolder } from "../../../contexts/terminals/src/contract.ts";
import type { startCore } from "../core-fixture.ts";
import type { TestDevice } from "../environment-client.ts";

export type ContractCore = Awaited<ReturnType<typeof startCore>>;

/** Raw result of one POST: Web `Response` (streaming body) and any AccessSession update issued by the Environment. */
export interface WireReply {
  response: Response;
  /** New AccessSession; null clears it, undefined leaves it unchanged (always undefined for Local owner transports). */
  session?: string | null | undefined;
}

/**
 * Transport: delivers a workbench request (path, JSON text, current AccessSession) to the Environment.
 * Desktop protocol is in-process `Request -> Response`, loopback is local HTTP (session in Cookie), and Relay is an E2E encrypted tunnel.
 */
export interface WorkbenchWire {
  post(path: string, body: string, session: string | null, signal: AbortSignal): Promise<WireReply>;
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
  /** Send once without device proof, read only the status code, and discard the body (ambiguous streams are closed by caller); Trusted devices should receive 403. */
  probe(path: string, body?: object): Promise<number>;
}

/** Environment for a single run: spawns independent clients on demand against the same core. */
export interface ContractEnvironment {
  environmentId: string;
  /**
   * Open a new client (new window, tab, or device) concurrently valid alongside existing clients. `label` is the device name.
   */
  client(label: string): Promise<WorkbenchClient>;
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
  | "device-policy";

export interface WorkbenchTransport {
  /** Transport name, e.g., desktop protocol, loopback, Relay. */
  name: string;
  /** Identity name, e.g., Local owner, Trusted device. */
  identity: string;
  /** Whether this identity must attach device proof for workbench endpoints (Local owner is proven by transport; Trusted device must sign). */
  proofRequired: boolean;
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
  session: string | null,
): Promise<{ reply: WireReply; abort: () => void }> {
  const controller = new AbortController();
  const timeout = AbortSignal.timeout(120_000);
  const reply = await wire.post(path, body, session, AbortSignal.any([controller.signal, timeout]));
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

/** Local owner: transport already proves identity (desktop via window boundary); requests omit session and device proof. */
export function localOwnerClient(wire: WorkbenchWire, holder: ControlHolder): WorkbenchClient {
  return {
    holder,
    async request(path, body = {}) {
      const { reply } = await send(wire, path, JSON.stringify(body), null);
      return {
        status: reply.response.status,
        headers: reply.response.headers,
        body: await readJson(reply.response),
      };
    },
    async stream(path, body = {}) {
      const { reply, abort } = await send(wire, path, JSON.stringify(body), null);
      return streamReply(reply, abort);
    },
    async requestText(path, text) {
      const { reply } = await send(wire, path, text, null);
      return {
        status: reply.response.status,
        headers: reply.response.headers,
        body: await readJson(reply.response),
      };
    },
    async probe(path, body = {}) {
      const { reply, abort } = await send(wire, path, JSON.stringify(body), null);
      await reply.response.body?.cancel().catch(() => undefined);
      abort();
      return reply.response.status;
    },
  };
}

/** Device proof purposes required per workbench endpoint (matches Web's `workbenchProof`); endpoints outside this table require no proof. */
const PROOF_PURPOSES: Readonly<Record<string, string>> = {
  "/api/terminals": "directory",
  "/api/environment/stream": "directory",
  "/api/layout": "layout-read",
  "/api/layout/watch": "layout-read",
  "/api/layout/edit": "layout-edit",
  "/api/terminal/rerun": "layout-edit",
  "/api/terminal/snapshot": "observe",
  "/api/inbox": "inbox",
  "/api/inbox/stream": "inbox",
  "/api/inbox/mark": "inbox",
  "/api/devices": "devices",
  "/api/policy": "policy",
};

/**
 * Trusted device: carries AccessSession (updated from replies), fetches a challenge per endpoint, and signs proof with the device key.
 * `session` is obtained when the device attaches (via grant or QR ticket).
 */
export function trustedDeviceClient(
  wire: WorkbenchWire,
  device: TestDevice,
  initialSession: string,
  holder: ControlHolder,
): WorkbenchClient {
  let session: string | null = initialSession;
  async function post(path: string, body: object) {
    const purpose = PROOF_PURPOSES[path];
    let proof = {};
    if (purpose) {
      const { reply } = await send(wire, "/api/challenge", JSON.stringify({ purpose }), session);
      if (reply.session !== undefined) session = reply.session;
      const challenge = (await readJson(reply.response)) as { challenge?: string } | undefined;
      if (reply.response.status !== 200 || !challenge?.challenge)
        throw new Error(`取 ${purpose} 挑战失败：${reply.response.status}`);
      proof = await device.prove(purpose, challenge.challenge);
    }
    const sent = await send(wire, path, JSON.stringify({ ...proof, ...body }), session);
    if (sent.reply.session !== undefined) session = sent.reply.session;
    return sent;
  }
  return {
    holder,
    async request(path, body = {}) {
      const { reply } = await post(path, body);
      return {
        status: reply.response.status,
        headers: reply.response.headers,
        body: await readJson(reply.response),
      };
    },
    async stream(path, body = {}) {
      const { reply, abort } = await post(path, body);
      return streamReply(reply, abort);
    },
    async requestText(path, text) {
      const { reply } = await send(wire, path, text, session);
      return {
        status: reply.response.status,
        headers: reply.response.headers,
        body: await readJson(reply.response),
      };
    },
    async probe(path, body = {}) {
      const { reply, abort } = await send(wire, path, JSON.stringify(body), session);
      await reply.response.body?.cancel().catch(() => undefined);
      abort();
      return reply.response.status;
    },
  };
}
