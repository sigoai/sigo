import type {
  ConnectionGrantLevel,
  FirstPartyConnectorId,
  InspectMcpServerResponse,
} from "@sigo/connectors/contract";
import { formatGrantLevelLabel, projectBotConnectedServices } from "@sigo/connectors/headless";
import {
  AlertTriangle,
  Check,
  ExternalLink,
  Plug,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Unplug,
} from "lucide-react";
import { useState } from "react";

import { Button, cn, toast } from "../../ui/index.ts";
import { leaveApp, pageOrigin } from "../account/page-location.ts";
import { savePendingConnectorOAuth, useBotConnectors } from "./connectors-api.ts";

const GRANT_LEVELS: readonly ConnectionGrantLevel[] = ["off", "read", "write"];

function GrantSelector({
  level,
  ownWriteAuto,
  disabled,
  onChangeLevel,
  onToggleOwnWriteAuto,
}: {
  readonly level: ConnectionGrantLevel;
  readonly ownWriteAuto: boolean;
  readonly disabled: boolean;
  readonly onChangeLevel: (next: ConnectionGrantLevel) => void;
  readonly onToggleOwnWriteAuto: (next: boolean) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div
        role="radiogroup"
        aria-label="Bot access level"
        className="inline-flex rounded-capsule bg-surface-card p-0.5 ring-1 ring-line-hair"
      >
        {GRANT_LEVELS.map((opt) => {
          const active = level === opt;
          return (
            <button
              key={opt}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={disabled}
              data-slot="connector-grant-option"
              data-grant-level={opt}
              onClick={() => onChangeLevel(opt)}
              className={cn(
                "h-6 cursor-pointer rounded-capsule border-0 px-2.5 text-caption transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-50",
                active
                  ? "bg-fill-segment-on font-semibold text-fg"
                  : "bg-transparent font-normal text-fg-muted hover:text-fg",
              )}
            >
              {formatGrantLevelLabel(opt)}
            </button>
          );
        })}
      </div>
      {level === "write" && (
        <label className="inline-flex cursor-pointer items-center gap-1.5 text-caption text-fg-muted">
          <input
            type="checkbox"
            checked={ownWriteAuto}
            disabled={disabled}
            data-slot="connector-own-write-auto"
            onChange={(event) => onToggleOwnWriteAuto(event.target.checked)}
          />
          <span>Auto own-writes</span>
        </label>
      )}
    </div>
  );
}

/**
 * `Connected services` section inside Bot settings (`BotHomePanel`, Decision 0051).
 * Manages environment-level first-party Connections (GitHub, Linear, Sentry, Slack),
 * independent per-Bot `ConnectionGrant`s (`off`, `read`, `write`, `ownWriteAuto`),
 * and owner-added remote MCP servers with `McpFrozenManifest` review & drift approval.
 */
export function ConnectedServicesSection({
  environmentId,
  botId,
}: {
  readonly environmentId: string;
  readonly botId: string;
}) {
  const {
    data,
    isLoading,
    startOAuth,
    connectToken,
    disconnect,
    setGrant,
    inspectMcp,
    saveMcp,
    refreshMcp,
    approveDrift,
    removeMcp,
  } = useBotConnectors(environmentId, botId);

  const [connectingId, setConnectingId] = useState<FirstPartyConnectorId | null>(null);
  const [tokenDraft, setTokenDraft] = useState("");
  const [apiBaseDraft, setApiBaseDraft] = useState("");

  const [mcpAddOpen, setMcpAddOpen] = useState(false);
  const [mcpUrlDraft, setMcpUrlDraft] = useState("");
  const [mcpTokenDraft, setMcpTokenDraft] = useState("");
  const [mcpPreview, setMcpPreview] = useState<InspectMcpServerResponse | null>(null);
  const [mcpNameDraft, setMcpNameDraft] = useState("");

  if (isLoading || !data) {
    return (
      <section aria-label="Connected services" className="flex flex-col gap-1.5">
        <h3 className="m-0 px-1 text-body font-bold text-fg">Connected services</h3>
        <div className="rounded-card bg-fill-regular px-3 py-2.5 text-body-sm text-fg-subtle">
          Loading connected services…
        </div>
      </section>
    );
  }

  const { firstParty, mcp } = projectBotConnectedServices(data, botId);

  function handleOAuth(connectorId: FirstPartyConnectorId) {
    startOAuth.mutate(
      {
        connectorId,
        botId,
        returnTo: `${pageOrigin()}/oauth/callback`,
        grantLevel: "write",
        ownWriteAuto: true,
        ...(apiBaseDraft.trim() && { apiBaseUrlOverride: apiBaseDraft.trim() }),
      },
      {
        onSuccess(res) {
          savePendingConnectorOAuth({
            environmentId,
            botId,
            returnPath: `/computers/${environmentId}/bots/${botId}`,
            state: res.state,
          });
          leaveApp(res.authorizeUrl);
        },
        onError() {
          toast.error("Could not start OAuth flow.");
        },
      },
    );
  }

  function handleTokenConnect(connectorId: FirstPartyConnectorId) {
    const trimmed = tokenDraft.trim();
    if (!trimmed) return;
    connectToken.mutate(
      {
        connectorId,
        token: trimmed,
        botId,
        grantLevel: "write",
        ownWriteAuto: true,
        ...(apiBaseDraft.trim() && { apiBaseUrlOverride: apiBaseDraft.trim() }),
      },
      {
        onSuccess(res) {
          setConnectingId(null);
          setTokenDraft("");
          setApiBaseDraft("");
          toast.success(
            res.updatedExisting
              ? `Updated ${res.connection.displayName}`
              : `Connected ${res.connection.displayName}`,
          );
        },
        onError() {
          toast.error("Could not verify credentials.");
        },
      },
    );
  }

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
    <section
      aria-label="Connected services"
      data-slot="bot-connected-services"
      className="flex flex-col gap-2"
    >
      <div className="flex items-center justify-between px-1">
        <h3 className="m-0 text-body font-bold text-fg">Connected services</h3>
        <span className="text-caption text-fg-subtle">Stored encrypted locally</span>
      </div>

      {/* First-party connectors: GitHub, Linear, Sentry, Slack */}
      <div className="overflow-hidden rounded-card bg-fill-regular">
        {firstParty.map((row, index) => {
          const isOpen = connectingId === row.manifest.id;
          const activeConn = row.connection;
          const grantLevel: ConnectionGrantLevel = row.grant?.level ?? "off";
          const ownWriteAuto = row.grant?.ownWriteAuto ?? true;

          return (
            <div
              key={row.manifest.id}
              data-slot="settings-connector-row"
              data-connector-id={row.manifest.id}
              className={cn(
                "flex flex-col gap-2 px-3 py-2.5",
                index > 0 && "border-t border-line-hair",
              )}
            >
              <div className="flex items-center gap-2">
                <span className="grid size-6 flex-none place-items-center rounded-tile bg-surface-card text-caption font-semibold text-fg-muted">
                  {row.manifest.shortCode}
                </span>
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-body font-medium text-fg">
                    {row.manifest.name}
                  </span>
                  <span className="truncate text-caption text-fg-subtle">
                    {activeConn
                      ? activeConn.status === "active"
                        ? activeConn.externalAccountLabel
                        : activeConn.status === "reauth_required"
                          ? `${activeConn.externalAccountLabel} · Needs re-auth`
                          : `${activeConn.externalAccountLabel} · Disconnected`
                      : "Not connected"}
                  </span>
                </div>
                {activeConn && activeConn.status === "active" ? (
                  <div className="flex flex-none items-center gap-1">
                    <button
                      type="button"
                      data-slot="settings-connector-reauth"
                      onClick={() => setConnectingId(isOpen ? null : row.manifest.id)}
                      className="inline-flex h-6 cursor-pointer items-center rounded-capsule border-0 bg-surface-card px-2 text-caption font-medium text-fg-muted ring-1 ring-line-hair hover:bg-fill-hover hover:text-fg"
                    >
                      Re-auth
                    </button>
                    <button
                      type="button"
                      aria-label={`Disconnect ${row.manifest.name}`}
                      data-slot="settings-connector-disconnect"
                      disabled={disconnect.isPending}
                      onClick={() =>
                        disconnect.mutate(activeConn.id, {
                          onSuccess() {
                            toast.success(`Disconnected ${row.manifest.name}.`);
                          },
                        })
                      }
                      className="grid size-6 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle hover:bg-fill-hover hover:text-danger"
                    >
                      <Unplug aria-hidden="true" className="size-3.5" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    data-slot="settings-connector-connect"
                    onClick={() => setConnectingId(isOpen ? null : row.manifest.id)}
                    className="inline-flex h-6.5 flex-none cursor-pointer items-center rounded-capsule border-0 bg-surface-popover px-2.5 text-caption font-medium text-fg shadow-rest ring-1 ring-line-hair hover:bg-fill-hover"
                  >
                    {activeConn?.status === "reauth_required" ? "Re-authorize" : "Connect"}
                  </button>
                )}
              </div>

              {activeConn && activeConn.status === "active" && (
                <GrantSelector
                  level={grantLevel}
                  ownWriteAuto={ownWriteAuto}
                  disabled={setGrant.isPending}
                  onChangeLevel={(next) =>
                    setGrant.mutate({
                      connectionId: activeConn.id,
                      level: next,
                      ownWriteAuto,
                    })
                  }
                  onToggleOwnWriteAuto={(nextAuto) =>
                    setGrant.mutate({
                      connectionId: activeConn.id,
                      level: grantLevel,
                      ownWriteAuto: nextAuto,
                    })
                  }
                />
              )}

              {isOpen && (
                <div
                  data-slot="settings-connector-auth-form"
                  className="flex flex-col gap-2 rounded-inner bg-surface-card p-2.5 ring-1 ring-line-hair"
                >
                  <Button
                    type="button"
                    size="small"
                    variant="secondary"
                    disabled={startOAuth.isPending}
                    onClick={() => handleOAuth(row.manifest.id)}
                  >
                    <ExternalLink aria-hidden="true" className="size-3.5" />
                    <span>Authorize via OAuth</span>
                  </Button>
                  <input
                    type="password"
                    value={tokenDraft}
                    onChange={(event) => setTokenDraft(event.target.value)}
                    aria-label={`${row.manifest.name} token`}
                    placeholder={`Or paste ${row.manifest.name} API token…`}
                    data-slot="settings-connector-token-input"
                    className="h-7 rounded-capsule border-0 bg-surface-popover px-2.5 text-body-sm text-fg ring-1 ring-line-hair outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
                  />
                  <input
                    type="url"
                    value={apiBaseDraft}
                    onChange={(event) => setApiBaseDraft(event.target.value)}
                    aria-label={`${row.manifest.name} API URL (optional)`}
                    placeholder="Optional API URL override"
                    data-slot="settings-connector-url-input"
                    className="h-7 rounded-capsule border-0 bg-surface-popover px-2.5 font-mono text-caption text-fg ring-1 ring-line-hair outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
                  />
                  <div className="flex justify-end gap-1.5">
                    <Button
                      type="button"
                      size="small"
                      variant="ghost"
                      onClick={() => setConnectingId(null)}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      size="small"
                      variant="primary"
                      disabled={connectToken.isPending || !tokenDraft.trim()}
                      data-slot="settings-connector-token-save"
                      onClick={() => handleTokenConnect(row.manifest.id)}
                    >
                      Save
                    </Button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Owner-added Remote MCP servers */}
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

      {mcp.length > 0 && (
        <div className="overflow-hidden rounded-card bg-fill-regular">
          {mcp.map((row, index) => {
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
    </section>
  );
}
