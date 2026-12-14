import { z } from "zod";

import type { McpLiveTool } from "../domain/mcp-manifest.ts";
import {
  assertAllowedConnectorUrl,
  parseJsonResponse,
  resolveFetch,
  type ConnectorFetchOptions,
  type ProviderToolExecutionResult,
} from "./http-adapters.ts";

const mcpToolWireSchema = z.object({
  name: z.string().min(1).max(160),
  description: z.string().max(4000).optional(),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  annotations: z
    .object({
      readOnlyHint: z.boolean().optional(),
      destructiveHint: z.boolean().optional(),
    })
    .optional(),
});

const mcpInitializeResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  result: z
    .object({
      serverInfo: z
        .object({
          name: z.string().min(1).max(120).optional(),
          version: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

const mcpToolsListResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  result: z
    .object({
      tools: z.array(mcpToolWireSchema),
    })
    .optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

const mcpToolsCallResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  result: z
    .object({
      content: z
        .array(
          z.object({
            type: z.string(),
            text: z.string().optional(),
          }),
        )
        .optional(),
      isError: z.boolean().optional(),
    })
    .optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

/** Error thrown when an upstream provider rejects credentials (HTTP 401/403) so the Connection enters `reauth_required`. */
function mcpHeaders(bearerToken?: string): Record<string, string> {
  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    ...(bearerToken !== undefined && { Authorization: `Bearer ${bearerToken}` }),
  };
}

/** Query a remote MCP JSON-RPC 2.0 HTTP server (`initialize` + `tools/list`). */
export async function fetchMcpToolsList(
  input: {
    readonly serverUrl: string;
    readonly bearerToken?: string | undefined;
  },
  options?: ConnectorFetchOptions,
): Promise<{ readonly serverName: string; readonly tools: readonly McpLiveTool[] }> {
  const url = assertAllowedConnectorUrl(input.serverUrl);
  const fetchFn = resolveFetch(options);
  const headers = mcpHeaders(input.bearerToken);

  let serverName = url.hostname;
  try {
    const initRes = await fetchFn(url.toString(), {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "sigo-connectors", version: "1.0.0" },
        },
      }),
    });
    if (initRes.ok) {
      const initParsed = mcpInitializeResponseSchema.safeParse(await initRes.json());
      if (initParsed.success && initParsed.data.result?.serverInfo?.name) {
        serverName = initParsed.data.result.serverInfo.name;
      }
    }
  } catch {
    // Some lightweight MCP endpoints only implement tools/list directly; continue to tools/list.
  }

  const listRes = await fetchFn(url.toString(), {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    }),
  });
  const listParsed = mcpToolsListResponseSchema.parse(await parseJsonResponse(listRes));
  if (listParsed.error) {
    throw new Error(`MCP tools/list failed: ${listParsed.error.message}`);
  }

  const tools: McpLiveTool[] = [];
  for (const tool of listParsed.result?.tools ?? []) {
    const entry: McpLiveTool = {
      name: tool.name,
      description: tool.description ?? "",
      inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
      ...(tool.annotations?.readOnlyHint !== undefined && {
        readOnlyHint: tool.annotations.readOnlyHint,
      }),
      ...(tool.annotations?.destructiveHint !== undefined && {
        destructiveHint: tool.annotations.destructiveHint,
      }),
    };
    tools.push(entry);
  }

  return { serverName, tools };
}

/** Invoke a single tool on an owner-added remote MCP server (`tools/call`). */
export async function callMcpTool(
  input: {
    readonly serverUrl: string;
    readonly bearerToken?: string | undefined;
    readonly toolName: string;
    readonly args: Record<string, unknown>;
  },
  options?: ConnectorFetchOptions,
): Promise<ProviderToolExecutionResult> {
  const url = assertAllowedConnectorUrl(input.serverUrl);
  const fetchFn = resolveFetch(options);
  const res = await fetchFn(url.toString(), {
    method: "POST",
    headers: mcpHeaders(input.bearerToken),
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: input.toolName,
        arguments: input.args,
      },
    }),
  });
  const parsed = mcpToolsCallResponseSchema.parse(await parseJsonResponse(res));
  if (parsed.error) {
    throw new Error(`MCP tools/call failed: ${parsed.error.message}`);
  }
  const contentItems = parsed.result?.content ?? [];
  const text = contentItems
    .map((item) => item.text ?? "")
    .filter((t) => t.length > 0)
    .join("\n");
  return {
    text: text || JSON.stringify(parsed.result ?? {}),
    data: parsed.result ?? {},
  };
}
