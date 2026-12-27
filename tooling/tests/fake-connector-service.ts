import { createServer, type IncomingMessage } from "node:http";

import { z } from "zod";

import { createFakeDeviceSignIn } from "./fake-connector-device-sign-in.ts";
import { createFakeSignIn, type FakeSignIn } from "./fake-connector-sign-in.ts";

/** One tool of a fake remote MCP service, and what calling it answers. */
export interface FakeConnectorTool {
  readonly name: string;
  readonly description?: string;
  readonly readOnly: boolean;
  readonly reply: string;
}

export interface FakeConnectorService {
  /** Address of the MCP endpoint. */
  readonly url: string;
  /** Tools the service offers now. Replace them to change the service under a running test. */
  tools: readonly FakeConnectorTool[];
  /** Names of the tools that were called, oldest first. */
  readonly calls: readonly string[];
  /** The sign-in of the service, when it offers one. */
  readonly signIn: FakeSignIn | undefined;
  close(): Promise<void>;
}

const requestSchema = z.object({
  id: z.unknown().optional(),
  method: z.string(),
  params: z.object({ name: z.string().optional() }).optional(),
});

async function readBody(request: IncomingMessage): Promise<string> {
  let body = "";
  request.setEncoding("utf8");
  for await (const chunk of request) body += String(chunk);
  return body;
}

/**
 * A remote MCP service on a loopback port. With `tokens`, every caller without one of them gets
 * `401`; with `signIn`, the owner signs in on a page of the service, or
 * enters a code there when it is `device_code`. The Rust twin is `sigo_connectors::test_support::FakeService`.
 */
export async function startFakeConnectorService(options: {
  readonly tools: readonly FakeConnectorTool[];
  readonly tokens?: readonly string[];
  readonly signIn?: "oauth" | "device_code";
}): Promise<FakeConnectorService> {
  const calls: string[] = [];
  const service = { tools: options.tools };
  let signIn: FakeSignIn | undefined;
  const server = createServer((request, response) => {
    void readBody(request).then((body) => {
      if (signIn?.answer(request, body, response)) return;
      if (!request.url?.startsWith("/mcp")) {
        // Nobody signs in here: not at an address for OAuth, nor for a code.
        response.writeHead(404).end();
        return;
      }
      response.setHeader("Content-Type", "application/json");
      const token = request.headers.authorization?.replace(/^Bearer /, "");
      if (options.tokens && !options.tokens.includes(token ?? "")) {
        response.statusCode = 401;
        response.end("{}");
        return;
      }
      const { id, method, params } = requestSchema.parse(JSON.parse(body));
      const answer = (result: unknown) =>
        response.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
      if (method === "initialize") {
        answer({ serverInfo: { name: "Docs MCP", version: "1.0.0" } });
      } else if (method === "tools/list") {
        answer({
          tools: service.tools.map((tool) => ({
            name: tool.name,
            description: tool.description ?? `Runs ${tool.name}`,
            inputSchema: { type: "object", properties: {} },
            annotations: { readOnlyHint: tool.readOnly },
          })),
        });
      } else {
        const tool = service.tools.find((candidate) => candidate.name === params?.name);
        if (tool) calls.push(tool.name);
        answer({ content: [{ type: "text", text: tool?.reply ?? "unknown tool" }] });
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP address.");
  const origin = `http://127.0.0.1:${address.port}`;
  if (options.signIn === "oauth") signIn = createFakeSignIn(origin);
  if (options.signIn === "device_code") signIn = createFakeDeviceSignIn(origin);
  return Object.assign(service, {
    signIn,
    url: `http://127.0.0.1:${address.port}/mcp`,
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  });
}

/** Points catalog entries of a test Host daemon at fake services, by connector id. */
export function connectorServerEnv(
  services: Readonly<Record<string, FakeConnectorService>>,
): NodeJS.ProcessEnv {
  return {
    SIGO_TEST_MODE: "1",
    SIGO_CONNECTOR_SERVER_URLS: JSON.stringify(
      Object.fromEntries(Object.entries(services).map(([id, service]) => [id, service.url])),
    ),
  };
}
