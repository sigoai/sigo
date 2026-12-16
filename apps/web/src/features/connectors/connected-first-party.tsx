import type { ConnectionGrantLevel, FirstPartyConnectorId } from "@sigo/connectors/contract";
import { formatGrantLevelLabel, projectBotConnectedServices } from "@sigo/connectors/headless";
import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";

import {
  BrandMark,
  cn,
  INSET_GROUP_CLASS,
  INSET_GROUP_DIVIDER_CLASS,
  Switch,
  toast,
} from "../../ui/index.ts";
import { leaveApp, pageOrigin } from "../account/page-location.ts";
import {
  BOT_SETTINGS_FIELD_LABEL_CLASS,
  BOT_SETTINGS_FIX_ACTION_CLASS,
  BOT_SETTINGS_ROW_BUTTON_CLASS,
  BOT_SETTINGS_ROW_CLASS,
  BOT_SETTINGS_TEXT_ACTION_CLASS,
  BotSettingsRowText,
} from "../bots/bot-settings-section.tsx";
import { ConnectorAuthForm } from "./connector-auth-form.tsx";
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
  const labelId = useId();
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-col gap-1.25">
        <span id={labelId} className={BOT_SETTINGS_FIELD_LABEL_CLASS}>
          Access
        </span>
        <div
          role="radiogroup"
          aria-labelledby={labelId}
          className="grid grid-cols-3 gap-0.5 rounded-capsule bg-fill-segment p-0.5"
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
                  "h-6.5 cursor-pointer rounded-capsule border-0 px-2 text-label whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-50",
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
      </div>
      {level === "write" && (
        <div className="flex items-center gap-2.5">
          <BotSettingsRowText
            title="Auto-approve own writes"
            sub="External sends still need your approval"
          />
          <Switch
            aria-label="Auto-approve own writes"
            data-slot="connector-own-write-auto"
            size="md"
            checked={ownWriteAuto}
            disabled={disabled}
            onCheckedChange={onToggleOwnWriteAuto}
          />
        </div>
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
  const { startOAuth, connectToken, disconnect, setGrant } = api;

  function handleOAuth(connectorId: FirstPartyConnectorId, apiBase: string) {
    startOAuth.mutate(
      {
        connectorId,
        botId,
        returnTo: `${pageOrigin()}/oauth/callback`,
        grantLevel: "write",
        ownWriteAuto: true,
        ...(apiBase && { apiBaseUrlOverride: apiBase }),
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

  function handleTokenConnect(connectorId: FirstPartyConnectorId, token: string, apiBase: string) {
    if (!token) return;
    connectToken.mutate(
      {
        connectorId,
        token,
        botId,
        grantLevel: "write",
        ownWriteAuto: true,
        ...(apiBase && { apiBaseUrlOverride: apiBase }),
      },
      {
        onSuccess(res) {
          setConnectingId(null);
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
                <BotSettingsRowText
                  title={name}
                  sub={
                    <>
                      <span aria-hidden="true" className={cn(STATUS_DOT, "bg-status-done")} />
                      <span className="truncate">
                        {activeConn.externalAccountLabel} · {formatGrantLevelLabel(grantLevel)}
                      </span>
                    </>
                  }
                />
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
                <BotSettingsRowText
                  title={name}
                  sub={
                    activeConn?.status === "reauth_required" ? (
                      <>
                        <span
                          aria-hidden="true"
                          className={cn(STATUS_DOT, "bg-status-attention")}
                        />
                        <span className="truncate">{activeConn.externalAccountLabel}</span>
                      </>
                    ) : (
                      "Not connected"
                    )
                  }
                />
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
              <div data-slot="settings-connector-details" className="flex flex-col gap-2 px-3 pb-3">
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
                <div className="flex justify-end gap-0.5">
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
              </div>
            )}

            {isOpen && (
              <ConnectorAuthForm
                name={name}
                oauthPending={startOAuth.isPending}
                tokenPending={connectToken.isPending}
                onOAuth={(apiBase) => handleOAuth(row.manifest.id, apiBase)}
                onSaveToken={(token, apiBase) =>
                  handleTokenConnect(row.manifest.id, token, apiBase)
                }
                onCancel={() => setConnectingId(null)}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
