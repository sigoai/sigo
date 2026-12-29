import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";

export type FakeProviderFailureMode =
  | "none"
  | "invalid_key"
  | "out_of_credit"
  | "rate_limited"
  | "model_unavailable"
  | "tool_unsupported";

export interface RecordedProviderRequest {
  readonly method: string;
  readonly url: string;
  readonly apiKey: string | undefined;
  readonly model: string | undefined;
  readonly isProbe: boolean;
}

export interface AnthropicReply {
  readonly streaming: boolean;
  disconnected(): boolean;
  send(text: string): void;
  finish(): void;
  call(name: string, input: object): void;
}

export interface FakeModelProviderOptions {
  readonly onAnthropicReply?: (reply: AnthropicReply, body: unknown) => void;
  readonly validApiKeys: readonly string[];
  readonly replyText?:
    | ((input: { readonly model: string; readonly body: unknown }) => string)
    | string;
  readonly models?: readonly string[];
  /** Optional TLS key/cert to serve over HTTPS (`https://127.0.0.1:<port>`) for custom endpoint E2E tests. */
  readonly tls?: { readonly key: string; readonly cert: string } | undefined;
}

export interface FakeModelProvider {
  readonly baseUrl: string;
  readonly requests: RecordedProviderRequest[];
  setValidApiKeys(keys: readonly string[]): void;
  setFailureMode(mode: FakeProviderFailureMode): void;
  setReplyText(
    reply: ((input: { readonly model: string; readonly body: unknown }) => string) | string,
  ): void;
  close(): Promise<void>;
}

async function readBodyText(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  const text = JSON.stringify(payload);
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(text),
  });
  response.end(text);
}

function startAnthropicReply(
  response: ServerResponse,
  model: string,
  streaming: boolean,
): AnthropicReply {
  response.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "close",
  });
  const emit = (type: string, fields: object = {}) => {
    response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
  };
  emit("message_start", {
    message: {
      id: "msg_fake_turn_1",
      type: "message",
      role: "assistant",
      content: [],
      model,
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 12, output_tokens: 1 },
    },
  });
  emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  return {
    streaming,
    disconnected: () => response.destroyed,
    send(text) {
      emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
    },
    call(name, input) {
      emit("content_block_stop", { index: 0 });
      emit("content_block_start", {
        index: 1,
        content_block: { type: "tool_use", id: crypto.randomUUID(), name, input: {} },
      });
      emit("content_block_delta", {
        index: 1,
        delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
      });
      emit("content_block_stop", { index: 1 });
      emit("message_delta", {
        delta: { stop_reason: "tool_use", stop_sequence: null },
        usage: { output_tokens: 8 },
      });
      emit("message_stop");
      response.end();
    },
    finish() {
      emit("content_block_stop", { index: 0 });
      emit("message_delta", {
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 8 },
      });
      emit("message_stop");
      response.end();
    },
  };
}

function writeOpenAiSse(response: ServerResponse, model: string, text: string): void {
  const chunks = [
    `data: ${JSON.stringify({
      id: "chatcmpl_fake_turn_1",
      object: "chat.completion.chunk",
      created: 1_750_000_000,
      model,
      choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
    })}\n\n`,
    `data: ${JSON.stringify({
      id: "chatcmpl_fake_turn_1",
      object: "chat.completion.chunk",
      created: 1_750_000_000,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
  response.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "close",
  });
  response.end(chunks);
}

/**
 * Start a local HTTP fake model provider speaking real Anthropic Messages API (`/v1/messages`) and
 * OpenAI Chat Completions API (`/v1/chat/completions`, `/v1/models`) for Playwright E2E tests.
 */
export async function startFakeModelProvider(
  options: FakeModelProviderOptions,
): Promise<FakeModelProvider> {
  let validKeys = new Set(options.validApiKeys);
  let failureMode: FakeProviderFailureMode = "none";
  let replyText: ((input: { readonly model: string; readonly body: unknown }) => string) | string =
    options.replyText ?? (({ model }) => `Verified reply from ${model}`);
  const listedModels = options.models ?? ["claude-sonnet-4-6", "claude-haiku-4-5", "gpt-5"];
  const requests: RecordedProviderRequest[] = [];

  const requestHandler = (req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const url = req.url ?? "/";
      const method = req.method ?? "GET";
      const isAnthropic = url.includes("/messages");
      const rawAuth = req.headers.authorization;
      const bearerKey =
        typeof rawAuth === "string" && rawAuth.startsWith("Bearer ")
          ? rawAuth.slice("Bearer ".length).trim()
          : undefined;
      const apiKey =
        typeof req.headers["x-api-key"] === "string" ? req.headers["x-api-key"] : bearerKey;

      if (method === "GET" && url.endsWith("/models")) {
        requests.push({ method, url, apiKey, model: undefined, isProbe: false });
        if (validKeys.size > 0 && (!apiKey || !validKeys.has(apiKey))) {
          return sendJson(res, 401, {
            error: { type: "authentication_error", message: "invalid api key" },
          });
        }
        return sendJson(res, 200, {
          data: listedModels.map((id) => ({ id, object: "model" })),
        });
      }

      const rawBody = await readBodyText(req);
      let parsedBody: Record<string, unknown> = {};
      try {
        const parsed: unknown = rawBody ? JSON.parse(rawBody) : {};
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          parsedBody = parsed as Record<string, unknown>;
        }
      } catch {
        return sendJson(res, 400, { error: { message: "invalid json" } });
      }

      const model = typeof parsedBody.model === "string" ? parsedBody.model : "unknown";
      const isProbe = rawBody.includes("sigo_probe_echo");
      requests.push({ method, url, apiKey, model, isProbe });

      // Validate API key unless explicitly overridden by a non-auth failure mode.
      if (
        failureMode === "invalid_key" ||
        (validKeys.size > 0 && (!apiKey || !validKeys.has(apiKey)))
      ) {
        return sendJson(res, 401, {
          type: "error",
          error: {
            type: "authentication_error",
            message: `Invalid API key rejected by fake provider (key=${apiKey ?? "missing"})`,
          },
        });
      }

      if (failureMode === "out_of_credit") {
        return sendJson(res, isAnthropic ? 400 : 402, {
          type: "error",
          error: {
            type: "invalid_request_error",
            message: "Your credit balance is too low to access the API.",
          },
        });
      }

      if (failureMode === "rate_limited") {
        return sendJson(res, 429, {
          type: "error",
          error: { type: "rate_limit_error", message: "Rate limit exceeded." },
        });
      }

      if (failureMode === "model_unavailable") {
        return sendJson(res, 404, {
          type: "error",
          error: { type: "not_found_error", code: "model_not_found", message: `model: ${model}` },
        });
      }

      if (isProbe) {
        if (failureMode === "tool_unsupported") {
          if (isAnthropic) {
            return sendJson(res, 200, {
              id: "msg_probe_text_only",
              type: "message",
              role: "assistant",
              stop_reason: "end_turn",
              content: [{ type: "text", text: "pong" }],
            });
          }
          return sendJson(res, 200, {
            id: "chatcmpl_probe_text_only",
            choices: [
              { index: 0, finish_reason: "stop", message: { role: "assistant", content: "pong" } },
            ],
          });
        }

        if (isAnthropic) {
          return sendJson(res, 200, {
            id: "msg_probe_ok",
            type: "message",
            role: "assistant",
            stop_reason: "tool_use",
            content: [
              {
                type: "tool_use",
                id: "toolu_probe_1",
                name: "sigo_probe_echo",
                input: { ok: true },
              },
            ],
          });
        }

        return sendJson(res, 200, {
          id: "chatcmpl_probe_ok",
          choices: [
            {
              index: 0,
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                tool_calls: [
                  {
                    id: "call_probe_1",
                    type: "function",
                    function: { name: "sigo_probe_echo", arguments: '{"ok":true}' },
                  },
                ],
              },
            },
          ],
        });
      }

      // Live Bot brain turn response (streaming SSE).
      const text =
        typeof replyText === "function" ? replyText({ model, body: parsedBody }) : replyText;
      // The question whether a model sees images is not streamed.
      if (rawBody.includes("Which two colors")) {
        return sendJson(
          res,
          200,
          isAnthropic
            ? { type: "message", role: "assistant", content: [{ type: "text", text }] }
            : { choices: [{ index: 0, message: { role: "assistant", content: text } }] },
        );
      }
      if (isAnthropic) {
        const reply = startAnthropicReply(res, model, parsedBody.stream === true);
        if (options.onAnthropicReply) return options.onAnthropicReply(reply, parsedBody);
        reply.send(text);
        return reply.finish();
      }
      return writeOpenAiSse(res, model, text);
    })();
  };

  const server = options.tls
    ? createHttpsServer(options.tls, requestHandler)
    : createServer(requestHandler);

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  const scheme = options.tls ? "https" : "http";
  const baseUrl = `${scheme}://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    requests,
    setValidApiKeys(keys) {
      validKeys = new Set(keys);
    },
    setFailureMode(mode) {
      failureMode = mode;
    },
    setReplyText(reply) {
      replyText = reply;
    },
    close() {
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
