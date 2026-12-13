import type { IncomingMessage, ServerResponse } from "node:http";

import {
  ENVIRONMENT_HELLO_MAX_BYTES,
  environmentHelloSchema,
  negotiateEnvironmentProtocol,
  type EnvironmentHello,
  type EnvironmentHelloReply,
} from "@sigo/environment/contract";

import { readJson, reject, send } from "./http-io.ts";

export function replyToHello(
  daemon: EnvironmentHello,
  client: EnvironmentHello,
): EnvironmentHelloReply {
  return { daemon, result: negotiateEnvironmentProtocol(client, daemon) };
}

/** Loopback and Relay use the same descriptor and result as the native oRPC hello. */
export async function serveProtocolHello(
  request: IncomingMessage,
  response: ServerResponse,
  daemon: EnvironmentHello,
): Promise<void> {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return reject(response, 405, "method_not_allowed");
  }
  if (Number(request.headers["content-length"]) > ENVIRONMENT_HELLO_MAX_BYTES) {
    request.resume();
    return reject(response, 413, "payload_too_large");
  }
  const hello = environmentHelloSchema.safeParse(
    await readJson(request, ENVIRONMENT_HELLO_MAX_BYTES),
  );
  if (!hello.success) return reject(response, 400, "invalid_request");
  return send(response, 200, replyToHello(daemon, hello.data));
}
