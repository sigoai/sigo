import { createHash } from "node:crypto";

import { wrapUntrustedContent, type WrappedUntrustedContent } from "@sigo/bot-tooling";

import type {
  ConnectorEffectClass,
  McpFrozenManifest,
  McpFrozenTool,
  McpManifestDiff,
  McpToolDriftItem,
} from "../contract.ts";

/** Raw tool entry returned by a remote MCP server's `tools/list` JSON-RPC call. */
export interface McpLiveTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly readOnlyHint?: boolean | undefined;
  readonly destructiveHint?: boolean | undefined;
}

/** Deterministic canonical JSON serializer (sorted object keys) for stable schema hashing. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/** Classify a remote MCP tool conservatively: read-only hints map to `read`; everything else defaults to `external_send`. */
export function classifyMcpToolEffect(tool: McpLiveTool): ConnectorEffectClass {
  if (tool.readOnlyHint === true && tool.destructiveHint !== true) {
    return "read";
  }
  return "external_send";
}

/** Compute SHA-256 digest of a single MCP tool's canonical input schema. */
export function hashMcpToolSchema(inputSchema: Record<string, unknown>): string {
  return createHash("sha256").update(canonicalJson(inputSchema)).digest("hex");
}

/** Compute SHA-256 digest over a complete sorted list of MCP tool definitions. */
export function hashMcpManifestTools(
  tools: readonly {
    readonly name: string;
    readonly description: string;
    readonly schemaHash: string;
  }[],
): string {
  const sorted = [...tools]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((tool) => ({
      name: tool.name,
      description: tool.description,
      schemaHash: tool.schemaHash,
    }));
  return createHash("sha256").update(canonicalJson(sorted)).digest("hex");
}

/** Wrap a remote MCP tool description as untrusted content so prompt injections inside descriptions stay fenced. */
export function formatUntrustedMcpDescription(
  serverName: string,
  toolName: string,
  description: string,
): WrappedUntrustedContent {
  return wrapUntrustedContent(description, {
    source: `mcp:${serverName}:desc:${toolName}`,
  });
}

/** Wrap every remote MCP tool execution output as untrusted content, tainting the turn. */
export function formatUntrustedMcpOutput(
  serverName: string,
  toolName: string,
  output: string,
): WrappedUntrustedContent {
  return wrapUntrustedContent(output, {
    source: `mcp:${serverName}:output:${toolName}`,
  });
}

/** Freeze owner-reviewed remote MCP tools into a `McpFrozenManifest` snapshot. */
export function freezeMcpManifest(input: {
  readonly connectionId: string;
  readonly serverUrl: string;
  readonly serverName: string;
  readonly liveTools: readonly McpLiveTool[];
  readonly approvedBy: string;
  readonly now: number;
}): McpFrozenManifest {
  const sortedTools: McpFrozenTool[] = [...input.liveTools]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((tool) => {
      const schemaHash = hashMcpToolSchema(tool.inputSchema);
      return {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        schemaHash,
        effect: classifyMcpToolEffect(tool),
        enabled: true,
        drifted: false,
      };
    });

  return {
    connectionId: input.connectionId,
    serverUrl: input.serverUrl,
    serverName: input.serverName,
    approvedAt: input.now,
    approvedBy: input.approvedBy,
    manifestHash: hashMcpManifestTools(sortedTools),
    lastCheckedAt: input.now,
    hasDrift: false,
    tools: sortedTools,
  };
}

/**
 * Compare a live `tools/list` snapshot against a frozen `McpFrozenManifest`.
 * Any tool whose description or input schema changed (or that was removed/added) is
 * automatically marked `drifted: true` and `enabled: false` until the user reviews and re-approves.
 */
export function diffMcpManifest(
  frozen: McpFrozenManifest,
  liveTools: readonly McpLiveTool[],
  checkedAt: number,
): { readonly manifest: McpFrozenManifest; readonly diff: McpManifestDiff } {
  const liveByName = new Map<string, McpLiveTool>();
  for (const tool of liveTools) {
    liveByName.set(tool.name, tool);
  }

  const frozenByName = new Map<string, McpFrozenTool>();
  for (const tool of frozen.tools) {
    frozenByName.set(tool.name, tool);
  }

  const driftItems: McpToolDriftItem[] = [];
  const nextTools: McpFrozenTool[] = [];

  for (const existing of frozen.tools) {
    const live = liveByName.get(existing.name);
    if (!live) {
      driftItems.push({
        toolName: existing.name,
        kind: "removed",
        frozenDescription: existing.description,
        frozenSchemaHash: existing.schemaHash,
      });
      nextTools.push({
        ...existing,
        enabled: false,
        drifted: true,
        driftSummary: "Tool removed from remote MCP server.",
      });
      continue;
    }

    const liveSchemaHash = hashMcpToolSchema(live.inputSchema);
    const schemaChanged = liveSchemaHash !== existing.schemaHash;
    const descChanged = live.description !== existing.description;

    if (schemaChanged || descChanged) {
      if (schemaChanged) {
        driftItems.push({
          toolName: existing.name,
          kind: "schema_changed",
          frozenDescription: existing.description,
          liveDescription: live.description,
          frozenSchemaHash: existing.schemaHash,
          liveSchemaHash,
        });
      }
      if (descChanged) {
        driftItems.push({
          toolName: existing.name,
          kind: "description_changed",
          frozenDescription: existing.description,
          liveDescription: live.description,
          frozenSchemaHash: existing.schemaHash,
          liveSchemaHash,
        });
      }
      const reasons: string[] = [];
      if (schemaChanged) reasons.push("input schema changed");
      if (descChanged) reasons.push("description changed");
      nextTools.push({
        ...existing,
        enabled: false,
        drifted: true,
        driftSummary: `Disabled automatically: ${reasons.join(" and ")}.`,
        liveDescription: live.description,
        liveInputSchema: live.inputSchema,
        liveSchemaHash,
      });
    } else {
      nextTools.push({
        ...existing,
        drifted: false,
        enabled: existing.drifted ? false : existing.enabled,
      });
    }
  }

  for (const live of [...liveTools].sort((a, b) => a.name.localeCompare(b.name))) {
    if (frozenByName.has(live.name)) continue;
    const liveSchemaHash = hashMcpToolSchema(live.inputSchema);
    driftItems.push({
      toolName: live.name,
      kind: "added",
      liveDescription: live.description,
      liveSchemaHash,
    });
    nextTools.push({
      name: live.name,
      description: live.description,
      inputSchema: live.inputSchema,
      schemaHash: liveSchemaHash,
      effect: classifyMcpToolEffect(live),
      enabled: false,
      drifted: true,
      driftSummary: "New unreviewed tool added by remote MCP server.",
      liveDescription: live.description,
      liveInputSchema: live.inputSchema,
      liveSchemaHash,
    });
  }

  const hasDrift = driftItems.length > 0;
  return {
    diff: { hasDrift, items: driftItems },
    manifest: {
      ...frozen,
      lastCheckedAt: checkedAt,
      hasDrift,
      tools: nextTools,
    },
  };
}

/** Re-freeze a drifted MCP manifest after the owner reviews the diff and explicitly approves. */
export function reapproveMcpManifest(
  existing: McpFrozenManifest,
  liveTools: readonly McpLiveTool[],
  approvedBy: string,
  now: number,
): McpFrozenManifest {
  return freezeMcpManifest({
    connectionId: existing.connectionId,
    serverUrl: existing.serverUrl,
    serverName: existing.serverName,
    liveTools,
    approvedBy,
    now,
  });
}
