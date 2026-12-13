import type { ConnectionGrantLevel, FirstPartyConnectorId } from "@sigo/connectors/contract";
import { formatGrantLevelLabel, projectBotConnectedServices } from "@sigo/connectors/headless";
import { ExternalLink, Unplug } from "lucide-react";
import { useState } from "react";

import { Button, cn, toast } from "../../ui/index.ts";
import { leaveApp, pageOrigin } from "../account/page-location.ts";
import { savePendingConnectorOAuth, type useBotConnectors } from "./connectors-api.ts";

const GRANT_LEVELS: readonly ConnectionGrantLevel[] = ["off", "read", "write"];

type FirstPartyRow = ReturnType<typeof projectBotConnectedServices>["firstParty"][number];
type ConnectorApi = ReturnType<typeof useBotConnectors>;

export function GrantSelector({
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
 * First-party connectors list (GitHub, Linear, Sentry, Slack) with inline OAuth and token auth.
 */
export function ConnectedFirstParty({
  api,
  rows,
  environmentId,
  botId,
}: {
  readonly api: ConnectorApi;
  readonly rows: readonly FirstPartyRow[];
  readonly environmentId: string;
  readonly botId: string;
}) {
  const [connectingId, setConnectingId] = useState<FirstPartyConnectorId | null>(null);
  const [tokenDraft, setTokenDraft] = useState("");
  const [apiBaseDraft, setApiBaseDraft] = useState("");
  const { startOAuth, connectToken, disconnect, setGrant } = api;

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

  return (
    <div className="overflow-hidden rounded-card bg-fill-regular">
      {rows.map((row, index) => {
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
                <span className="truncate text-body font-medium text-fg">{row.manifest.name}</span>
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
  );
}
