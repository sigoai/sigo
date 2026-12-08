import type { Page } from "@playwright/test";

import { responseFrame } from "#test-fixtures/relay-contract";

// Same observation and fault-injection hooks for `/api/*` requests from the page to the environment across both transports:
// - Via Relay: observes `{path, body, session}` at the browser encryption boundary and matches the corresponding WebSocket via ciphertext auth tag.
//   Can hold requests, drop responses, or read response status and hold specific frames on the stream.
// - Local workbench: same-origin `fetch("/api/...")` (Local owner cookie); wraps `window.fetch` to record bodies, hold requests, or drop replies.
// Can hold the next matching request by path, or drop its reply after the environment has processed it to simulate lost acknowledgements.
// Injected only in test pages; product code has no hooks.

export interface ApiRequestRecord {
  path: string;
  body: unknown;
  /** Environment status code recorded when the Relay response probe is enabled. */
  status?: number;
}

interface RequestMatch {
  path: string;
  match?: string;
}

interface RelayResponseGate extends RequestMatch {
  data?: string;
}

interface ApiProbe {
  requests: ApiRequestRecord[];
  hold(path: string, match?: string): void;
  lose(path: string, match?: string): void;
  holdReply(path: string, match?: string): void;
  held(): number;
  release(): void;
  holdRelayResponse(gate: RelayResponseGate): void;
  heldRelayResponses(): number;
  releaseRelayResponses(): void;
}

declare global {
  interface Window {
    apiProbe?: ApiProbe;
  }
}

interface ApiProbeOptions {
  initialHold?: RequestMatch;
  relayResponses?: boolean;
  relayEmptyResponse?: RequestMatch & { status: number };
}

function probe({
  options: config,
  frames,
}: {
  options: ApiProbeOptions;
  frames: typeof responseFrame;
}) {
  type RelayRequest = { request: ApiRequestRecord; body: string; emptyStatus?: number };
  const requests: ApiRequestRecord[] = [];
  const rules: {
    path: string;
    match?: string | undefined;
    action: "hold" | "hold-reply" | "lose";
  }[] = config.initialHold ? [{ ...config.initialHold, action: "hold" }] : [];
  const pending = new Map<string, RelayRequest>();
  const held: (() => void)[] = [];
  const responseGates: RelayResponseGate[] = [];
  const heldResponses: (() => void)[] = [];
  const incoming = new WeakMap<ArrayBuffer, RelayRequest>();
  const decoder = new TextDecoder();

  function bytesOf(data: BufferSource) {
    return ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data);
  }

  // The tunnel prepends an ephemeral public key before the ciphertext; the trailing 16 bytes remain the AES-GCM auth tag.
  const frameTag = (data: BufferSource) => String.fromCharCode(...bytesOf(data).subarray(-16));
  function takeAction(path: string, body: string) {
    const index = rules.findIndex(
      (rule) => rule.path === path && (!rule.match || body.includes(rule.match)),
    );
    return index < 0 ? undefined : rules.splice(index, 1)[0]?.action;
  }

  const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
  crypto.subtle.encrypt = async (algorithm, key, data) => {
    const plain = decoder.decode(data);
    if (!plain.startsWith('{"path":"/api/')) return encrypt(algorithm, key, data);
    const parsed: unknown = parseRequestBody(plain);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !("session" in parsed) ||
      !("path" in parsed) ||
      typeof parsed.path !== "string" ||
      !("body" in parsed) ||
      typeof parsed.body !== "string"
    )
      return encrypt(algorithm, key, data);
    const request = { path: parsed.path, body: parseRequestBody(parsed.body) };
    requests.push(request);
    const encrypted = await encrypt(algorithm, key, data);
    pending.set(frameTag(encrypted), { request, body: parsed.body });
    return encrypted;
  };

  function parseRequestBody(body: string): unknown {
    try {
      return body ? JSON.parse(body) : undefined;
    } catch {
      return body;
    }
  }

  if (config.relayResponses || config.relayEmptyResponse) {
    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
    const encoder = new TextEncoder();
    let emptyResponse = config.relayEmptyResponse;
    // Read response status or hold a frame after normal decryption, preserving encrypted transport and server-side handling.
    crypto.subtle.decrypt = async (algorithm, key, data) => {
      const plain = await decrypt(algorithm, key, data);
      const buffer = ArrayBuffer.isView(data) ? data.buffer : data;
      const entry = buffer instanceof ArrayBuffer && incoming.get(buffer);
      if (!entry) return plain;
      const bytes = new Uint8Array(plain);
      if (bytes[0] === frames.headers) {
        const head: unknown = JSON.parse(decoder.decode(bytes.subarray(1)));
        if (
          head &&
          typeof head === "object" &&
          "status" in head &&
          typeof head.status === "number"
        ) {
          if (
            emptyResponse?.path === entry.request.path &&
            (!emptyResponse.match || entry.body.includes(emptyResponse.match))
          ) {
            entry.emptyStatus = emptyResponse.status;
            emptyResponse = undefined;
          }
          entry.request.status = entry.emptyStatus ?? head.status;
          if (entry.emptyStatus !== undefined) {
            const replacement = encoder.encode(
              JSON.stringify({ ...head, status: entry.emptyStatus }),
            );
            const frame = new Uint8Array(replacement.length + 1);
            frame[0] = frames.headers;
            frame.set(replacement, 1);
            return frame.buffer;
          }
        }
      }
      if (entry.emptyStatus !== undefined) return Uint8Array.of(frames.end).buffer;
      const index = responseGates.findIndex(
        (gate) =>
          gate.path === entry.request.path &&
          (!gate.match || entry.body.includes(gate.match)) &&
          (gate.data
            ? bytes[0] === frames.data && decoder.decode(bytes.subarray(1)).includes(gate.data)
            : bytes[0] === frames.headers),
      );
      if (index >= 0) {
        responseGates.splice(index, 1);
        await new Promise<void>((resolve) => heldResponses.push(resolve));
      }
      return plain;
    };
  }
  // Local workbench: same-origin `/api/*` uses direct fetch.
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const here = new URL(location.href);
    if (
      url.protocol !== here.protocol ||
      url.host !== here.host ||
      !url.pathname.startsWith("/api/")
    )
      return nativeFetch(request);
    const body = request.body ? await request.clone().text() : "";
    requests.push({ path: url.pathname, body: parseRequestBody(body) });
    const action = takeAction(url.pathname, body);
    if (action === "hold") await new Promise<void>((resolve) => held.push(resolve));
    const response = await nativeFetch(request);
    if (action === "hold-reply") await new Promise<void>((resolve) => held.push(resolve));
    if (action !== "lose") return response;
    // Environment already processed the request: discard the reply so the page cannot tell whether it arrived.
    await response.body?.cancel();
    throw new TypeError("Failed to fetch");
  };

  const NativeSocket = window.WebSocket;
  class ProbedSocket extends NativeSocket {
    #tunnel = new URL(this.url).pathname.endsWith("/browser");
    #sent = false;
    #lose = false;
    #entry: RelayRequest | undefined;

    override send(data: Parameters<WebSocket["send"]>[0]) {
      if (
        this.#tunnel &&
        !this.#sent &&
        (data instanceof ArrayBuffer || ArrayBuffer.isView(data))
      ) {
        this.#sent = true;
        const tag = frameTag(data);
        this.#entry = pending.get(tag);
        pending.delete(tag);
        const action = this.#entry && takeAction(this.#entry.request.path, this.#entry.body);
        if (action === "hold") {
          held.push(() => super.send(data));
          return;
        }
        this.#lose = action === "lose";
      }
      super.send(data);
    }

    override addEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) {
      if (!listener) return;
      if (type !== "message") return super.addEventListener(type, listener, options);
      const wrapped = (event: Event) => {
        if (
          (config.relayResponses || config.relayEmptyResponse) &&
          this.#entry &&
          event instanceof MessageEvent &&
          event.data instanceof ArrayBuffer
        )
          incoming.set(event.data, this.#entry);
        // Environment already processed the request and returned response headers: drop it and disconnect so the client cannot tell whether it arrived.
        if (this.#lose && this.#sent) {
          this.#lose = false;
          this.close();
          return;
        }
        if (typeof listener === "function") listener.call(this, event);
        else listener.handleEvent(event);
      };
      super.addEventListener(type, wrapped, options);
    }
  }
  window.WebSocket = ProbedSocket;
  window.apiProbe = {
    requests,
    hold: (path, match) => rules.push({ path, match, action: "hold" }),
    lose: (path, match) => rules.push({ path, match, action: "lose" }),
    holdReply: (path, match) => rules.push({ path, match, action: "hold-reply" }),
    held: () => held.length,
    release() {
      for (const send of held.splice(0)) send();
    },
    holdRelayResponse: (gate) => responseGates.push(gate),
    heldRelayResponses: () => heldResponses.length,
    releaseRelayResponses() {
      for (const resume of heldResponses.splice(0)) resume();
    },
  };
}

export async function installApiProbe(page: Page, options: ApiProbeOptions = {}) {
  await page.addInitScript(probe, { options, frames: responseFrame });
  return {
    /** Sent `/api/*` requests (optionally filtered by path). */
    requests: (path?: string) =>
      page.evaluate(
        (filter) =>
          (window.apiProbe?.requests ?? []).filter(({ path }) => !filter || path === filter),
        path,
      ),
    /** Hold the next request matching path (and containing `match` in body) until `release`. */
    hold: (path: string, match?: string) =>
      page.evaluate(([value, text]) => window.apiProbe?.hold(value, text), [path, match] as const),
    /** Deliver the next matching request to the environment, then drop its reply. */
    lose: (path: string, match?: string) =>
      page.evaluate(([value, text]) => window.apiProbe?.lose(value, text), [path, match] as const),
    /** Local workbench: request completed, hold its reply so the edit remains in pending state. */
    holdReply: (path: string, match?: string) =>
      page.evaluate(([value, text]) => window.apiProbe?.holdReply(value, text), [
        path,
        match,
      ] as const),
    held: () => page.evaluate(() => window.apiProbe?.held() ?? 0),
    release: () => page.evaluate(() => window.apiProbe?.release()),
    /** Hold one matching Relay response frame. Matches data frames when `data` is provided, otherwise header frames. */
    holdRelayResponse: (gate: RelayResponseGate) =>
      page.evaluate((value) => window.apiProbe?.holdRelayResponse(value), gate),
    heldRelayResponses: () => page.evaluate(() => window.apiProbe?.heldRelayResponses() ?? 0),
    releaseRelayResponses: () => page.evaluate(() => window.apiProbe?.releaseRelayResponses()),
  };
}

/** AccessSession stored by the page in this tab (stored in sessionStorage by Web). */
export function pageAccessSession(page: Page) {
  return page.evaluate(
    () =>
      Object.entries(sessionStorage).find(([key]) => key.startsWith("sigo-relay-session:"))?.[1],
  );
}
