import type { Page } from "@playwright/test";

// Request observation and fault injection at the Workbench operation port and Local owner fetch.
// The product connection keeps using the real Secure channel and transport.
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
  topicOpens: string[];
  releaseTopicOpens(): void;
  holdTopicState(path: string): void;
  heldTopicStates(): number;
  releaseTopicStates(): void;
  hold(path: string, match?: string): void;
  lose(path: string, match?: string): void;
  holdReply(path: string, match?: string): void;
  holdRequestAndReply(path: string, match: string): void;
  reject(path: string, status: number, value: object, match?: string): void;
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
  recordResponses?: boolean;
  initialHold?: RequestMatch;
  initialTopicHold?: string;
  observeTopicStates?: boolean;
  relayResponses?: boolean;
  relayEmptyResponse?: RequestMatch & { status: number };
  rejectResponses?: (RequestMatch & { status: number; value: object; hold?: boolean })[];
}

function probe(config: ApiProbeOptions) {
  const requests: ApiRequestRecord[] = [];
  const topicOpens: string[] = [];
  const topicPaths = new Map<string, string>();
  const heldTopicOpens: (() => void)[] = [];
  const heldTopicStates: (() => void)[] = [];
  let heldTopicOpenPath = config.initialTopicHold;
  let nextHeldTopicState: string | undefined;
  const rules: {
    path: string;
    match?: string | undefined;
    action: "hold" | "hold-reply" | "hold-request-and-reply" | "lose";
  }[] = config.initialHold ? [{ ...config.initialHold, action: "hold" }] : [];
  const held: (() => void)[] = [];
  const responseGates: RelayResponseGate[] = [];
  const heldResponses: (() => void)[] = [];
  const rejections: NonNullable<ApiProbeOptions["rejectResponses"]> = [
    ...(config.rejectResponses ?? []),
  ];
  const decoder = new TextDecoder();

  function takeAction(path: string, body: string) {
    const index = rules.findIndex(
      (rule) => rule.path === path && (!rule.match || body.includes(rule.match)),
    );
    return index < 0 ? undefined : rules.splice(index, 1)[0]?.action;
  }

  function parseRequestBody(body: string): unknown {
    try {
      return body ? JSON.parse(body) : undefined;
    } catch {
      return body;
    }
  }

  function rejection(path: string, body: string) {
    const index = rejections.findIndex(
      (response) => response.path === path && (!response.match || body.includes(response.match)),
    );
    if (index >= 0) return rejections.splice(index, 1)[0];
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
    const rejected = rejection(url.pathname, body);
    if (rejected) {
      if (rejected.hold) await new Promise<void>((resolve) => held.push(resolve));
      return Response.json(rejected.value, { status: rejected.status });
    }
    const action = takeAction(url.pathname, body);
    if (action === "hold" || action === "hold-request-and-reply")
      await new Promise<void>((resolve) => held.push(resolve));
    const response = await nativeFetch(request);
    if (action === "hold-reply" || action === "hold-request-and-reply")
      await new Promise<void>((resolve) => held.push(resolve));
    if (action !== "lose") return response;
    // Environment already processed the request: discard the reply so the page cannot tell whether it arrived.
    await response.body?.cancel();
    throw new TypeError("Failed to fetch");
  };

  // The Workbench sends one request port to the Worker. Proxy only ports whose replies are being
  // measured or held so other operations keep their normal path and backpressure.
  const nativePost = MessagePort.prototype.postMessage;
  const addPortListener = MessagePort.prototype.addEventListener;
  if (config.observeTopicStates)
    Reflect.set(
      MessagePort.prototype,
      "addEventListener",
      function (
        this: MessagePort,
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        options?: boolean | AddEventListenerOptions,
      ) {
        if (!listener) return;
        if (type !== "message" || typeof listener !== "function")
          return addPortListener.call(this, type, listener, options);
        addPortListener.call(
          this,
          type,
          (event) => {
            const data: unknown = event instanceof MessageEvent ? event.data : undefined;
            if (
              nextHeldTopicState &&
              data &&
              typeof data === "object" &&
              "kind" in data &&
              data.kind === "topic-state" &&
              "request" in data &&
              typeof data.request === "string" &&
              topicPaths.get(data.request) === nextHeldTopicState &&
              "state" in data &&
              data.state &&
              typeof data.state === "object" &&
              "live" in data.state &&
              data.state.live === true
            ) {
              nextHeldTopicState = undefined;
              heldTopicStates.push(() => listener.call(this, event));
              return;
            }
            listener.call(this, event);
          },
          options,
        );
      },
    );
  Reflect.set(
    MessagePort.prototype,
    "postMessage",
    function (
      this: MessagePort,
      data: unknown,
      transfer?: Transferable[] | StructuredSerializeOptions,
    ) {
      const direct = () => {
        if (Array.isArray(transfer)) nativePost.call(this, data, { transfer });
        else nativePost.call(this, data, transfer);
      };
      if (
        data &&
        typeof data === "object" &&
        "kind" in data &&
        data.kind === "topic-open" &&
        "target" in data &&
        data.target &&
        typeof data.target === "object" &&
        "path" in data.target &&
        typeof data.target.path === "string" &&
        "request" in data &&
        typeof data.request === "string"
      ) {
        topicOpens.push(data.target.path);
        topicPaths.set(data.request, data.target.path);
        if (data.target.path === heldTopicOpenPath) {
          heldTopicOpens.push(direct);
          return;
        }
        return direct();
      }
      if (
        !data ||
        typeof data !== "object" ||
        !("kind" in data) ||
        data.kind !== "request" ||
        !("path" in data) ||
        typeof data.path !== "string" ||
        !("body" in data)
      )
        return direct();
      const original = (Array.isArray(transfer) ? transfer : transfer?.transfer)?.[0];
      if (!(original instanceof MessagePort)) return direct();

      const request: ApiRequestRecord = { path: data.path, body: data.body };
      const body = JSON.stringify(data.body) ?? "";
      requests.push(request);
      const rejected = rejection(request.path, body);
      if (rejected) {
        const respond = () => {
          request.status = rejected.status;
          nativePost.call(
            original,
            {
              kind: "head",
              status: rejected.status,
              headers: { "content-type": "application/json" },
            },
            {},
          );
          nativePost.call(
            original,
            {
              kind: "data",
              bytes: new TextEncoder().encode(JSON.stringify(rejected.value)).buffer,
            },
            {},
          );
          nativePost.call(original, { kind: "end" }, {});
          original.close();
        };
        if (rejected.hold) held.push(respond);
        else respond();
        return;
      }
      const action = takeAction(request.path, body);
      if (
        !action &&
        !config.recordResponses &&
        !config.relayResponses &&
        !config.relayEmptyResponse
      )
        return direct();

      const channel = new MessageChannel();
      const worker = channel.port1;
      let replaceBody = false;
      let finished = false;
      function cancelWorker() {
        nativePost.call(worker, { kind: "cancel" }, {});
        worker.close();
      }
      original.addEventListener("message", ({ data: command }: MessageEvent<unknown>) => {
        if (replaceBody && !finished) {
          finished = true;
          nativePost.call(original, { kind: "end" }, {});
          cancelWorker();
          return;
        }
        if (!finished) nativePost.call(worker, command, {});
      });
      original.addEventListener("close", cancelWorker, { once: true });
      worker.addEventListener("message", ({ data: reply }: MessageEvent<unknown>) => {
        if (finished || !reply || typeof reply !== "object" || !("kind" in reply)) return;
        if (reply.kind === "head" && "status" in reply && typeof reply.status === "number") {
          request.status = reply.status;
          if (action === "lose") {
            finished = true;
            nativePost.call(original, { kind: "error", error: "closed" }, {});
            cancelWorker();
            return;
          }
          const replacement = config.relayEmptyResponse;
          if (
            replacement?.path === request.path &&
            (!replacement.match || body.includes(replacement.match))
          ) {
            request.status = replacement.status;
            delete config.relayEmptyResponse;
            replaceBody = true;
            nativePost.call(original, { ...reply, status: replacement.status }, {});
            return;
          }
          request.status = reply.status;
          if (action === "hold-reply" || action === "hold-request-and-reply") {
            held.push(() => nativePost.call(original, reply, {}));
            return;
          }
        }
        const index = responseGates.findIndex(
          (gate) =>
            gate.path === request.path &&
            (!gate.match || body.includes(gate.match)) &&
            (gate.data
              ? reply.kind === "data" &&
                "bytes" in reply &&
                reply.bytes instanceof ArrayBuffer &&
                decoder.decode(reply.bytes).includes(gate.data)
              : reply.kind === "head"),
        );
        if (index >= 0) {
          responseGates.splice(index, 1);
          heldResponses.push(() => nativePost.call(original, reply, {}));
        } else nativePost.call(original, reply, {});
      });
      worker.addEventListener(
        "close",
        () => {
          if (!finished && !replaceBody) original.close();
        },
        { once: true },
      );
      original.start();
      worker.start();
      const send = () => nativePost.call(this, data, { transfer: [channel.port2] });
      if (action === "hold" || action === "hold-request-and-reply") held.push(send);
      else send();
    },
  );

  window.apiProbe = {
    requests,
    topicOpens,
    releaseTopicOpens() {
      heldTopicOpenPath = undefined;
      for (const send of heldTopicOpens.splice(0)) send();
    },
    holdTopicState(path) {
      nextHeldTopicState = path;
    },
    heldTopicStates: () => heldTopicStates.length,
    releaseTopicStates() {
      for (const deliver of heldTopicStates.splice(0)) deliver();
    },
    hold: (path, match) => rules.push({ path, match, action: "hold" }),
    lose: (path, match) => rules.push({ path, match, action: "lose" }),
    holdReply: (path, match) => rules.push({ path, match, action: "hold-reply" }),
    holdRequestAndReply: (path, match) =>
      rules.push({ path, match, action: "hold-request-and-reply" }),
    reject: (path, status, value, match) =>
      rejections.push({ path, status, value, ...(match ? { match } : {}) }),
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
  await page.addInitScript(probe, options);
  await page.evaluate(probe, options);
  return {
    topicOpens: (path: string) =>
      page.evaluate(
        (value) => (window.apiProbe?.topicOpens ?? []).filter((p) => p === value),
        path,
      ),
    releaseTopicOpens: () => page.evaluate(() => window.apiProbe?.releaseTopicOpens()),
    holdTopicState: (path: string) =>
      page.evaluate((value) => window.apiProbe?.holdTopicState(value), path),
    heldTopicStates: () => page.evaluate(() => window.apiProbe?.heldTopicStates() ?? 0),
    releaseTopicStates: () => page.evaluate(() => window.apiProbe?.releaseTopicStates()),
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
    /** Require one release to send the request and another to deliver its reply. */
    holdRequestAndReply: (path: string, match: string) =>
      page.evaluate(([value, text]) => window.apiProbe?.holdRequestAndReply(value, text), [
        path,
        match,
      ] as const),
    /** Next matching request is answered locally with the given status and JSON body. */
    reject: (path: string, status: number, value: object, match?: string) =>
      page.evaluate(
        ([target, code, body, pattern]) =>
          window.apiProbe?.reject(target, code, body, pattern ?? undefined),
        [path, status, value, match ?? null] as const,
      ),
    held: () => page.evaluate(() => window.apiProbe?.held() ?? 0),
    release: () => page.evaluate(() => window.apiProbe?.release()),
    /** Hold one matching Relay response frame. Matches data frames when `data` is provided, otherwise header frames. */
    holdRelayResponse: (gate: RelayResponseGate) =>
      page.evaluate((value) => window.apiProbe?.holdRelayResponse(value), gate),
    heldRelayResponses: () => page.evaluate(() => window.apiProbe?.heldRelayResponses() ?? 0),
    releaseRelayResponses: () => page.evaluate(() => window.apiProbe?.releaseRelayResponses()),
  };
}
