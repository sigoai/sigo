import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { CliBrainToolDefinition } from "./cli-subprocess-port.ts";

export interface CliMcpToolCallResult {
  readonly text: string;
  readonly isError?: boolean | undefined;
}

export type CliMcpToolExecutor = (input: {
  readonly botId: string;
  readonly callId: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}) => Promise<CliMcpToolCallResult>;

export interface StartCliMcpBridgeOptions {
  readonly botId: string;
  readonly tools: readonly CliBrainToolDefinition[];
  readonly executeTool: CliMcpToolExecutor;
}

export interface CliMcpBridgeHandle {
  readonly url: string;
  readonly token: string;
  readonly configPath: string;
  close(): Promise<void>;
}

const MAX_MCP_BODY_BYTES = 1024 * 1024;

function toPlainObject(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return Object.fromEntries(Object.entries(value));
}

function readJsonBody(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    request.on("data", (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > MAX_MCP_BODY_BYTES) {
        reject(new Error("MCP request body too large."));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text.trim() ? JSON.parse(text) : undefined);
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

function writeJsonRpc(
  response: ServerResponse,
  status: number,
  payload: Record<string, unknown>,
): void {
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(payload));
}

function matchesBearerToken(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader?.startsWith("Bearer ")) return false;
  const candidate = Buffer.from(authHeader.slice("Bearer ".length).trim(), "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

/**
 * Ephemeral loopback JSON-RPC 2.0 MCP server exposing ONLY Sigo's declared `BotToolPack` tools
 * for a single personal subscription CLI turn (ADR-0032).
 * Also writes a `0600` temporary `--mcp-config` file for `--strict-mcp-config`.
 */
export async function startCliMcpBridge(
  options: StartCliMcpBridgeOptions,
): Promise<CliMcpBridgeHandle> {
  const token = randomBytes(32).toString("base64url");
  const allowedTools = new Map(options.tools.map((tool) => [tool.name, tool]));
  let callCounter = 0;

  const server: Server = createServer((req, res) => {
    void (async () => {
      if (req.url !== "/mcp") {
        writeJsonRpc(res, 404, { error: "not_found" });
        return;
      }
      if (!matchesBearerToken(req.headers.authorization, token)) {
        writeJsonRpc(res, 401, { error: "unauthorized" });
        return;
      }
      if (req.method !== "POST") {
        writeJsonRpc(res, 405, { error: "method_not_allowed" });
        return;
      }

      let rawBody: unknown;
      try {
        rawBody = await readJsonBody(req);
      } catch {
        writeJsonRpc(res, 400, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        });
        return;
      }

      const rpc = toPlainObject(rawBody);
      if (!rpc || rpc["jsonrpc"] !== "2.0" || typeof rpc["method"] !== "string") {
        writeJsonRpc(res, 400, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid JSON-RPC request" },
        });
        return;
      }

      const id = rpc["id"] ?? null;
      const method = rpc["method"];

      if (method === "notifications/initialized" || method.startsWith("notifications/")) {
        res.writeHead(202, { "Cache-Control": "no-store" });
        res.end();
        return;
      }

      if (method === "initialize") {
        writeJsonRpc(res, 200, {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "sigo-bot-tools", version: "1.0.0" },
          },
        });
        return;
      }

      if (method === "tools/list") {
        writeJsonRpc(res, 200, {
          jsonrpc: "2.0",
          id,
          result: {
            tools: options.tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              inputSchema: tool.parameters,
            })),
          },
        });
        return;
      }

      if (method === "tools/call") {
        const params = toPlainObject(rpc["params"]);
        const name = typeof params?.["name"] === "string" ? params["name"] : "";
        if (!name || !allowedTools.has(name)) {
          writeJsonRpc(res, 200, {
            jsonrpc: "2.0",
            id,
            error: {
              code: -32601,
              message: `Tool "${name || "(missing)"}" is not declared in Sigo's BotToolPack.`,
            },
          });
          return;
        }
        const args = toPlainObject(params?.["arguments"]) ?? {};
        callCounter += 1;
        const callId = `mcp_${callCounter}_${randomBytes(4).toString("hex")}`;
        try {
          const result = await options.executeTool({
            botId: options.botId,
            callId,
            name,
            arguments: args,
          });
          writeJsonRpc(res, 200, {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: result.text }],
              isError: result.isError === true,
            },
          });
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          writeJsonRpc(res, 200, {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: `Tool execution failed: ${message}` }],
              isError: true,
            },
          });
        }
        return;
      }

      writeJsonRpc(res, 200, {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    })();
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const addr = server.address();
      if (!addr || typeof addr === "string") reject(new Error("Missing MCP bridge port."));
      else resolve(addr.port);
    });
  });

  const url = `http://127.0.0.1:${port}/mcp`;
  const configPath = join(tmpdir(), `sigo-mcp-${randomBytes(8).toString("hex")}.json`);
  const mcpConfig = {
    mcpServers: {
      sigo: {
        type: "http",
        url,
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    },
  };
  writeFileSync(configPath, `${JSON.stringify(mcpConfig, null, 2)}\n`, { mode: 0o600 });
  chmodSync(configPath, 0o600);

  let closed = false;
  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    rmSync(configPath, { force: true });
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  return { url, token, configPath, close };
}
