import { botConversationRejection, type BotApiTransport } from "@sigo/bots/client";
import { ModelAccessRequestError, parseModelAccessErrorBody } from "@sigo/model-access/client";

import {
  EnvironmentError,
  expectOk,
  readJson,
  type EnvironmentConnection,
} from "./environment/connection.ts";

/** Adapt Bot requests and streams to the Computer's Secure channel. */
export function createMobileBotTransport(environment: EnvironmentConnection): BotApiTransport {
  async function postBot(path: string, body: object, signal: AbortSignal) {
    try {
      return await expectOk(await environment.post(path, body, signal));
    } catch (error) {
      if (error instanceof EnvironmentError) {
        if (path.startsWith("/api/models/")) {
          const parsed = parseModelAccessErrorBody(error.body);
          if (parsed) {
            throw new ModelAccessRequestError(
              parsed.code,
              parsed.message,
              error.status,
              parsed.normalizedError,
            );
          }
        }
        throw botConversationRejection(path, error.status, error.code) ?? error;
      }
      throw error;
    }
  }

  return {
    async postJson(path, body, signal) {
      // Provider key verification probes have a 30s timeout on Host daemon; keep Mobile above that.
      const effectiveSignal = signal ?? AbortSignal.timeout(45_000);
      const reply = await postBot(path, body, effectiveSignal);
      return readJson(reply);
    },
    async openStream(path, body, signal) {
      const effectiveSignal = signal ?? new AbortController().signal;
      const reply = await postBot(path, body, effectiveSignal);
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            for await (const chunk of reply.chunks()) {
              controller.enqueue(chunk);
            }
            controller.close();
          } catch (error) {
            controller.error(error);
          }
        },
        cancel() {
          void reply.discard().catch(() => undefined);
        },
      });
      // React Native's Response constructor does not expose a ReadableStream body.
      const response = new Response(null, {
        status: reply.status,
        headers: { "Content-Type": "application/x-ndjson" },
      });
      return Object.defineProperty(response, "body", { value: stream });
    },
  };
}
