import type { ConnectionGrantLevel, InspectMcpServerResponse } from "@sigo/connectors/contract";
import { projectBotConnectedServices } from "@sigo/connectors/headless";
import { AlertTriangle, Check, Plug, Plus, RefreshCw, ShieldAlert, Trash2 } from "lucide-react";
import { useState } from "react";

import { Button, cn, toast } from "../../ui/index.ts";
import { GrantSelector } from "./connected-first-party.tsx";
import type { useBotConnectors } from "./connectors-api.ts";

type McpRow = ReturnType<typeof projectBotConnectedServices>["mcp"][number];
type ConnectorApi = ReturnType<typeof useBotConnectors>;

/**
 * Owner-added remote MCP servers: inspect and freeze manifests, schema drift approval, and grants.
 */
export function ConnectedMcpServers({
  api,
  rows,
  botId,
}: {
  readonly api: ConnectorApi;
  readonly rows: readonly McpRow[];
  readonly botId: string;
}) {
  const { inspectMcp, saveMcp, refreshMcp, approveDrift, removeMcp, setGrant } = api;
  const [mcpAddOpen, setMcpAddOpen] = useState(false);
  const [mcpUrlDraft, setMcpUrlDraft] = useState("");
  const [mcpTokenDraft, setMcpTokenDraft] = useState("");
  const [mcpPreview, setMcpPreview] = useState<InspectMcpServerResponse | null>(null);
  const [mcpNameDraft, setMcpNameDraft] = useState("");

  function handleInspectMcp() {
    const trimmedUrl = mcpUrlDraft.trim();
    if (!trimmedUrl) return;
    inspectMcp.mutate(
      {
        serverUrl: trimmedUrl,
        ...(mcpTokenDraft.trim() && { bearerToken: mcpTokenDraft.trim() }),
      },
      {
        onSuccess(res) {
          setMcpPreview(res);
          setMcpNameDraft(res.serverName);
        },
        onError() {
          toast.error("Could not inspect remote MCP server. Check URL and credentials.");
        },
      },
    );
  }

  function handleSaveMcp() {
    if (!mcpPreview) return;
    saveMcp.mutate(
      {
        serverUrl: mcpPreview.serverUrl,
        serverName: mcpNameDraft.trim() || mcpPreview.serverName,
        ...(mcpTokenDraft.trim() && { bearerToken: mcpTokenDraft.trim() }),
        expectedManifestHash: mcpPreview.manifestHash,
        botId,
        grantLevel: "read",
        ownWriteAuto: false,
      },
      {
        onSuccess(res) {
          setMcpAddOpen(false);
          setMcpUrlDraft("");
          setMcpTokenDraft("");
          setMcpPreview(null);
          setMcpNameDraft("");
          toast.success(`Frozen and saved ${res.connection.displayName}`);
        },
        onError() {
          toast.error("Could not freeze MCP manifest (the remote schema may have changed).");
        },
      },
    );
  }

  return (
    <>
      <div className="flex items-center justify-between px-1 pt-1">
        <span className="text-label font-semibold text-fg-muted">Remote MCP servers</span>
        <button
          type="button"
          data-slot="mcp-add-toggle"
          onClick={() => {
            setMcpAddOpen((open) => !open);
            setMcpPreview(null);
          }}
          className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-capsule border-0 bg-fill-regular px-2 text-caption font-medium text-fg hover:bg-fill-hover"
        >
          <Plus aria-hidden="true" className="size-3" />
          <span>Add remote MCP</span>
        </button>
      </div>

      {mcpAddOpen && (
        <div
          data-slot="mcp-add-form"
          className="flex flex-col gap-2 rounded-card bg-fill-regular p-3 ring-1 ring-line-hair"
        >
          <span className="text-caption text-fg-subtle">
            Remote MCP servers are owner-added only. Tool schemas are frozen on approval; any
            upstream change disables drifted tools automatically.
          </span>
          <input
            type="url"
            value={mcpUrlDraft}
            onChange={(event) => setMcpUrlDraft(event.target.value)}
            aria-label="Remote MCP server URL"
            placeholder="https://mcp.example.com"
            data-slot="mcp-url-input"
            className="h-7 rounded-capsule border-0 bg-surface-popover px-2.5 font-mono text-caption text-fg ring-1 ring-line-hair outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
          />
          <input
            type="password"
            value={mcpTokenDraft}
            onChange={(event) => setMcpTokenDraft(event.target.value)}
            aria-label="Remote MCP bearer token (optional)"
            placeholder="Optional Bearer token"
            data-slot="mcp-token-input"
            className="h-7 rounded-capsule border-0 bg-surface-popover px-2.5 text-caption text-fg ring-1 ring-line-hair outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
          />
          <div className="flex justify-end gap-1.5">
            <Button
              type="button"
              size="small"
              variant="secondary"
              disabled={inspectMcp.isPending || !mcpUrlDraft.trim()}
              data-slot="mcp-inspect-button"
              onClick={handleInspectMcp}
            >
              <Plug aria-hidden="true" className="size-3.5" />
              <span>Inspect tools</span>
            </Button>
          </div>

          {mcpPreview && (
            <div
              data-slot="mcp-inspect-preview"
              className="flex flex-col gap-2 rounded-inner bg-surface-card p-2.5 ring-1 ring-line-hair"
            >
              <input
                type="text"
                value={mcpNameDraft}
                onChange={(event) => setMcpNameDraft(event.target.value)}
                aria-label="MCP server name"
                className="h-7 rounded-capsule border-0 bg-surface-popover px-2.5 text-body-sm font-medium text-fg ring-1 ring-line-hair"
              />
              <span className="text-caption text-fg-subtle">
                {mcpPreview.tools.length} tools discovered (treated as untrusted content):
              </span>
              <div className="flex flex-col gap-1">
                {mcpPreview.tools.map((tool) => (
                  <div
                    key={tool.name}
                    data-slot="mcp-preview-tool"
                    className="flex flex-col gap-0.5 rounded-inner bg-surface-card-dim px-2 py-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-caption font-medium text-fg">
                        {tool.name}
                      </span>
                      <span className="rounded-capsule bg-fill-chip px-1.5 text-caption text-fg-muted">
                        {tool.effect}
                      </span>
                    </div>
                    <span className="text-caption text-fg-subtle">
                      {tool.description || "No description"}
                    </span>
                  </div>
                ))}
              </div>
              <Button
                type="button"
                size="small"
                variant="primary"
                disabled={saveMcp.isPending}
                data-slot="mcp-save-button"
                onClick={handleSaveMcp}
              >
                <Check aria-hidden="true" className="size-3.5" />
                <span>Approve and freeze</span>
              </Button>
            </div>
          )}
        </div>
      )}

      {rows.length > 0 && (
        <div className="overflow-hidden rounded-card bg-fill-regular">
          {rows.map((row, index) => {
            const manifest = row.connection.mcpManifest;
            const grantLevel: ConnectionGrantLevel = row.grant?.level ?? "off";
            const ownWriteAuto = row.grant?.ownWriteAuto ?? false;

            return (
              <div
                key={row.connection.id}
                data-slot="mcp-connection-row"
                data-connection-id={row.connection.id}
                data-has-drift={manifest?.hasDrift ? "true" : "false"}
                className={cn(
                  "flex flex-col gap-2 px-3 py-2.5",
                  index > 0 && "border-t border-line-hair",
                )}
              >
                <div className="flex items-center gap-2">
                  <Plug aria-hidden="true" className="size-3.5 flex-none text-fg-muted" />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-body font-medium text-fg">
                      {row.connection.displayName}
                    </span>
                    <span className="truncate font-mono text-caption text-fg-subtle">
                      {manifest?.tools.length ?? 0} frozen tools · {row.connection.mcpServerUrl}
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-label={`Check ${row.connection.displayName} for schema changes`}
                    data-slot="mcp-refresh-button"
                    disabled={refreshMcp.isPending}
                    onClick={() =>
                      refreshMcp.mutate(row.connection.id, {
                        onSuccess(res) {
                          if (res.diff.hasDrift) {
                            toast.warning(
                              "MCP schema drift detected; drifted tools were disabled.",
                            );
                          } else {
                            toast.success("MCP manifest matches frozen snapshot.");
                          }
                        },
                      })
                    }
                    className="grid size-6 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle hover:bg-fill-hover hover:text-fg"
                  >
                    <RefreshCw aria-hidden="true" className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${row.connection.displayName}`}
                    data-slot="mcp-remove-button"
                    disabled={removeMcp.isPending}
                    onClick={() => removeMcp.mutate(row.connection.id)}
                    className="grid size-6 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle hover:bg-fill-hover hover:text-danger"
                  >
                    <Trash2 aria-hidden="true" className="size-3.5" />
                  </button>
                </div>

                {manifest?.hasDrift && (
                  <div
                    data-slot="mcp-drift-banner"
                    className="flex flex-col gap-1.5 rounded-inner bg-status-attention-dim p-2 ring-1 ring-status-attention-ring"
                  >
                    <div className="flex items-center gap-1.5 text-caption font-semibold text-status-attention">
                      <AlertTriangle aria-hidden="true" className="size-3.5 flex-none" />
                      <span>
                        Schema drift detected ({row.driftedCount} tool
                        {row.driftedCount === 1 ? "" : "s"} disabled)
                      </span>
                    </div>
                    {manifest.tools
                      .filter((t) => t.drifted)
                      .map((tool) => (
                        <div key={tool.name} className="flex flex-col text-caption text-fg-muted">
                          <span className="font-mono font-medium text-fg">{tool.name}</span>
                          <span>{tool.driftSummary}</span>
                        </div>
                      ))}
                    <Button
                      type="button"
                      size="small"
                      variant="primary"
                      disabled={approveDrift.isPending}
                      data-slot="mcp-approve-drift-button"
                      onClick={() =>
                        approveDrift.mutate(
                          { connectionId: row.connection.id },
                          {
                            onSuccess() {
                              toast.success("Approved updated MCP manifest.");
                            },
                          },
                        )
                      }
                    >
                      <ShieldAlert aria-hidden="true" className="size-3.5" />
                      <span>Approve updated manifest</span>
                    </Button>
                  </div>
                )}

                <GrantSelector
                  level={grantLevel}
                  ownWriteAuto={ownWriteAuto}
                  disabled={setGrant.isPending}
                  onChangeLevel={(next) =>
                    setGrant.mutate({
                      connectionId: row.connection.id,
                      level: next,
                      ownWriteAuto,
                    })
                  }
                  onToggleOwnWriteAuto={(nextAuto) =>
                    setGrant.mutate({
                      connectionId: row.connection.id,
                      level: grantLevel,
                      ownWriteAuto: nextAuto,
                    })
                  }
                />
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
