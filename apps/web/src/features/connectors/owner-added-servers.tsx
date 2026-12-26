import type { ConnectionGrantLevel } from "@sigo/connectors/contract";
import type { BotOwnerAddedRow } from "@sigo/connectors/headless";
import { AlertTriangle, Plug, RefreshCw, ShieldAlert, Trash2 } from "lucide-react";
import { useState } from "react";

import { Button, toast } from "../../ui/index.ts";
import {
  BOT_SETTINGS_ROW_CLASS,
  BOT_SETTINGS_ROW_DETAILS_CLASS,
  BOT_SETTINGS_TEXT_ACTION_CLASS,
  BotSettingsNote,
  BotSettingsRowText,
  BotSettingsSection,
} from "../bots/bot-settings-section.tsx";
import { GrantSelector } from "./connector-service-rows.tsx";
import type { useBotConnectors } from "./connectors-api.ts";
import { McpManifestReview, reviewDriftedTools } from "./mcp-manifest-review.tsx";

type ConnectorApi = ReturnType<typeof useBotConnectors>;

/**
 * Servers that the owner added by address: adding one, the review of its tools, and its grant.
 */
export function OwnerAddedServers({
  api,
  rows,
}: {
  readonly api: ConnectorApi;
  readonly rows: readonly BotOwnerAddedRow[];
}) {
  const { addServer, refreshMcp, approveDrift, removeMcp, setGrant } = api;
  const [mcpAddOpen, setMcpAddOpen] = useState(false);
  const [mcpUrlDraft, setMcpUrlDraft] = useState("");
  const [mcpTokenDraft, setMcpTokenDraft] = useState("");

  function handleAdd() {
    addServer.mutate(
      { serverUrl: mcpUrlDraft.trim(), token: mcpTokenDraft.trim() },
      {
        onSuccess(answer) {
          // Otherwise the page of the server opens, and the owner comes back from there.
          if (answer.outcome !== "added") return;
          setMcpAddOpen(false);
          setMcpUrlDraft("");
          setMcpTokenDraft("");
        },
      },
    );
  }

  function handleRefresh(connectionId: string) {
    refreshMcp.mutate(connectionId, {
      onSuccess(res) {
        if (res.diff.hasDrift) {
          toast.warning("Its tools need your review.");
        } else {
          toast.success("Its tools are as you reviewed them.");
        }
      },
      onError() {
        toast.error("Could not check the MCP server. Please try again.");
      },
    });
  }

  function handleApproveDrift(connectionId: string, expectedManifestHash: string) {
    approveDrift.mutate(
      { connectionId, expectedManifestHash },
      {
        onSuccess() {
          toast.success("The Bot can use these tools. It asks you each time.");
        },
        onError() {
          toast.error("Not approved. The server may have changed again. Check it, then review.");
        },
      },
    );
  }

  return (
    <BotSettingsSection
      label="Remote MCP servers"
      data-slot="remote-mcp-servers"
      action={
        <button
          type="button"
          data-slot="mcp-add-toggle"
          aria-label="Add a remote MCP server"
          aria-expanded={mcpAddOpen}
          onClick={() => setMcpAddOpen((open) => !open)}
          className={BOT_SETTINGS_TEXT_ACTION_CLASS}
        >
          Add…
        </button>
      }
    >
      {rows.length === 0 && !mcpAddOpen && <BotSettingsNote>None yet</BotSettingsNote>}
      {mcpAddOpen && (
        <div data-slot="mcp-add-form" className={BOT_SETTINGS_ROW_DETAILS_CLASS}>
          <span className="text-label text-fg-subtle">
            Sigo asks the server how to sign in. You review its tools before the Bot can use them,
            and again when they change.
          </span>
          <input
            type="text"
            inputMode="url"
            value={mcpUrlDraft}
            onChange={(event) => setMcpUrlDraft(event.target.value)}
            aria-label="Remote MCP server URL"
            placeholder="https://mcp.example.com/mcp"
            data-slot="mcp-url-input"
            className="h-7.5 rounded-row border-0 bg-fill-faint px-2.5 font-mono text-caption text-fg ring-1 ring-line-well outline-none ring-inset focus-visible:ring-2 focus-visible:ring-line-focus"
          />
          <input
            type="password"
            value={mcpTokenDraft}
            onChange={(event) => setMcpTokenDraft(event.target.value)}
            aria-label="Remote MCP bearer token (optional)"
            placeholder="Optional Bearer token"
            data-slot="mcp-token-input"
            className="h-7.5 rounded-row border-0 bg-fill-faint px-2.5 text-caption text-fg ring-1 ring-line-well outline-none ring-inset focus-visible:ring-2 focus-visible:ring-line-focus"
          />
          <div className="flex justify-end gap-1.5">
            <Button
              type="button"
              size="small"
              variant="secondary"
              disabled={addServer.isPending || !mcpUrlDraft.trim()}
              data-slot="mcp-connect-button"
              onClick={handleAdd}
            >
              <Plug aria-hidden="true" className="size-3.5" />
              <span>Connect</span>
            </Button>
          </div>
        </div>
      )}

      {rows.map((row) => {
        const manifest = row.connection.mcpManifest;
        const liveManifestHash = manifest?.liveManifestHash;
        const grantLevel: ConnectionGrantLevel = row.grant?.level ?? "off";

        return (
          <div
            key={row.connection.id}
            data-slot="mcp-connection-row"
            data-connection-id={row.connection.id}
            data-has-drift={manifest?.hasDrift ? "true" : "false"}
            className="flex flex-col"
          >
            <div className={BOT_SETTINGS_ROW_CLASS}>
              <BotSettingsRowText
                title={row.connection.displayName}
                sub={
                  <span className="truncate font-mono">
                    {manifest?.tools.length ?? 0} tools · {row.connection.serverUrl}
                  </span>
                }
              />
              <button
                type="button"
                aria-label={`Check ${row.connection.displayName} for schema changes`}
                data-slot="mcp-refresh-button"
                disabled={refreshMcp.isPending}
                onClick={() => handleRefresh(row.connection.id)}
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

            <div className={BOT_SETTINGS_ROW_DETAILS_CLASS}>
              {manifest?.hasDrift && (
                <div
                  data-slot="mcp-drift-banner"
                  className="flex flex-col gap-1.5 rounded-inner bg-status-attention-dim p-2 ring-1 ring-status-attention-ring"
                >
                  <div className="flex items-center gap-1.5 text-caption font-semibold text-status-attention">
                    <AlertTriangle aria-hidden="true" className="size-3.5 flex-none" />
                    <span>
                      {row.connection.status === "unreviewed"
                        ? "Review its tools. The Bot cannot use them yet."
                        : "Its tools changed. The Bot cannot use them until you review them."}
                    </span>
                  </div>
                  {liveManifestHash === undefined ? (
                    <>
                      <span className="text-caption text-fg-muted">
                        Check the server again to see what changed.
                      </span>
                      <Button
                        type="button"
                        size="small"
                        variant="secondary"
                        disabled={refreshMcp.isPending}
                        data-slot="mcp-check-again-button"
                        onClick={() => handleRefresh(row.connection.id)}
                      >
                        <RefreshCw aria-hidden="true" className="size-3.5" />
                        <span>Check again</span>
                      </Button>
                    </>
                  ) : (
                    <McpManifestReview
                      // Text of a later change has to be opened again.
                      key={liveManifestHash}
                      tools={reviewDriftedTools(manifest)}
                      approveLabel="Allow these tools"
                      approveIcon={<ShieldAlert aria-hidden="true" className="size-3.5" />}
                      approveSlot="mcp-approve-drift-button"
                      pending={approveDrift.isPending}
                      onApprove={() => handleApproveDrift(row.connection.id, liveManifestHash)}
                    />
                  )}
                </div>
              )}

              <GrantSelector
                kind={row.connection.kind}
                level={grantLevel}
                disabled={setGrant.isPending}
                onChangeLevel={(level) =>
                  setGrant.mutate({ connectionId: row.connection.id, level })
                }
              />
            </div>
          </div>
        );
      })}
    </BotSettingsSection>
  );
}
