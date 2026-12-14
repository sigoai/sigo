import type { ConnectionGrantLevel, FirstPartyConnectorId } from "@sigo/connectors/contract";
import { formatGrantLevelLabel, projectBotConnectedServices } from "@sigo/connectors/headless";
import { ChevronRight, ExternalLink } from "lucide-react";
import { useState } from "react";

import {
  BrandMark,
  Button,
  cn,
  INSET_GROUP_CLASS,
  INSET_GROUP_DIVIDER_CLASS,
  toast,
} from "../../ui/index.ts";
import { leaveApp, pageOrigin } from "../account/page-location.ts";
import {
  BOT_SETTINGS_FIX_ACTION_CLASS,
  BOT_SETTINGS_ROW_BUTTON_CLASS,
  BOT_SETTINGS_ROW_CLASS,
  BOT_SETTINGS_TEXT_ACTION_CLASS,
} from "../bots/bot-settings-section.tsx";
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
        className="inline-flex rounded-capsule bg-fill-segment p-0.5"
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

const STATUS_DOT = "size-1.75 flex-none rounded-capsule";

/**
 * First-party connectors list (GitHub, Linear, Sentry, Slack) with inline OAuth and token auth. A
 * connected row opens its per-Bot `ConnectionGrant` details.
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
  const [detailsId, setDetailsId] = useState<FirstPartyConnectorId | null>(null);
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
    <div className={INSET_GROUP_CLASS}>
      {rows.map((row, index) => {
        const name = row.manifest.name;
        const isOpen = connectingId === row.manifest.id;
        const activeConn = row.connection;
        const active = activeConn?.status === "active";
        const detailsOpen = active && detailsId === row.manifest.id;
        const grantLevel: ConnectionGrantLevel = row.grant?.level ?? "off";
        const ownWriteAuto = row.grant?.ownWriteAuto ?? true;
        const toggleConnecting = () => setConnectingId(isOpen ? null : row.manifest.id);
        const mark = <BrandMark brand={row.manifest.id} className="text-fg" />;

        return (
          <div
            key={row.manifest.id}
            data-slot="settings-connector-row"
            data-connector-id={row.manifest.id}
            className={cn(index > 0 && INSET_GROUP_DIVIDER_CLASS)}
          >
            {active ? (
              <button
                type="button"
                aria-expanded={detailsOpen}
                data-slot="settings-connector-details-toggle"
                onClick={() => setDetailsId(detailsOpen ? null : row.manifest.id)}
                className={BOT_SETTINGS_ROW_BUTTON_CLASS}
              >
                {mark}
                <span className="min-w-0 flex-1 truncate">{name}</span>
                <span className="flex min-w-0 items-center gap-1.5 text-fg-subtle">
                  <span aria-hidden="true" className={cn(STATUS_DOT, "bg-status-done")} />
                  <span className="truncate">{activeConn.externalAccountLabel}</span>
                </span>
                <ChevronRight
                  aria-hidden="true"
                  className={cn(
                    "size-3 flex-none text-fg-subtle transition-transform",
                    detailsOpen && "rotate-90",
                  )}
                />
              </button>
            ) : (
              <div className={BOT_SETTINGS_ROW_CLASS}>
                {mark}
                <span className="min-w-0 flex-1 truncate">{name}</span>
                {activeConn?.status === "reauth_required" && (
                  <span className="flex min-w-0 items-center gap-1.5 text-fg-subtle">
                    <span aria-hidden="true" className={cn(STATUS_DOT, "bg-status-attention")} />
                    <span className="truncate">{activeConn.externalAccountLabel}</span>
                  </span>
                )}
                <button
                  type="button"
                  data-slot="settings-connector-connect"
                  aria-expanded={isOpen}
                  onClick={toggleConnecting}
                  className={
                    activeConn?.status === "reauth_required"
                      ? BOT_SETTINGS_FIX_ACTION_CLASS
                      : BOT_SETTINGS_TEXT_ACTION_CLASS
                  }
                >
                  {activeConn?.status === "reauth_required" ? "Re-authorize" : "Connect"}
                </button>
              </div>
            )}

            {detailsOpen && (
              <div
                data-slot="settings-connector-details"
                className="flex flex-wrap items-center gap-2 px-3 pb-2.5 pl-9"
              >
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
                <span className="flex-1" />
                <button
                  type="button"
                  data-slot="settings-connector-reauth"
                  aria-expanded={isOpen}
                  onClick={toggleConnecting}
                  className={BOT_SETTINGS_TEXT_ACTION_CLASS}
                >
                  Re-authorize
                </button>
                <button
                  type="button"
                  aria-label={`Disconnect ${name}`}
                  data-slot="settings-connector-disconnect"
                  disabled={disconnect.isPending}
                  onClick={() =>
                    disconnect.mutate(activeConn.id, {
                      onSuccess() {
                        toast.success(`Disconnected ${name}.`);
                      },
                    })
                  }
                  className={cn(BOT_SETTINGS_TEXT_ACTION_CLASS, "hover:text-danger")}
                >
                  Disconnect
                </button>
              </div>
            )}

            {isOpen && (
              <div className="px-3 pb-2.5">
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
                    aria-label={`${name} token`}
                    placeholder={`Or paste ${name} API token…`}
                    data-slot="settings-connector-token-input"
                    className="h-7 rounded-capsule border-0 bg-surface-popover px-2.5 text-body-sm text-fg ring-1 ring-line-hair outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
                  />
                  <input
                    type="url"
                    value={apiBaseDraft}
                    onChange={(event) => setApiBaseDraft(event.target.value)}
                    aria-label={`${name} API URL (optional)`}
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
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
