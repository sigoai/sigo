import type { ConnectionGrantLevel, ConnectionKind } from "@sigo/connectors/contract";
import {
  connectorErrorText,
  formatConnectionStatus,
  formatGrantLevelLabel,
  grantLevelsOf,
  type BotServiceRow,
} from "@sigo/connectors/headless";
import { ChevronRight, Plug } from "lucide-react";
import { useId, useState } from "react";

import { BrandMark, cn, isBrandMark, toast } from "../../ui/index.ts";
import {
  BOT_SETTINGS_FIELD_LABEL_CLASS,
  BOT_SETTINGS_PILL_ACTION_CLASS,
  BOT_SETTINGS_ROW_BUTTON_CLASS,
  BOT_SETTINGS_ROW_CLASS,
  BOT_SETTINGS_ROW_DETAILS_CLASS,
  BOT_SETTINGS_TEXT_ACTION_CLASS,
  BotSettingsRowText,
} from "../bots/bot-settings-section.tsx";
import { ConnectorAuthForm } from "./connector-auth-form.tsx";
import type { useBotConnectors } from "./connectors-api.ts";
import { DeviceSignInDialog } from "./dialog/device-sign-in-dialog.tsx";

type ConnectorApi = ReturnType<typeof useBotConnectors>;

export function GrantSelector({
  kind,
  level,
  disabled,
  onChangeLevel,
}: {
  readonly kind: ConnectionKind;
  readonly level: ConnectionGrantLevel;
  readonly disabled: boolean;
  readonly onChangeLevel: (next: ConnectionGrantLevel) => void;
}) {
  const labelId = useId();
  return (
    <div className="flex flex-col gap-1.25">
      <span id={labelId} className={BOT_SETTINGS_FIELD_LABEL_CLASS}>
        Access
      </span>
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        className="grid auto-cols-fr grid-flow-col gap-0.5 rounded-capsule bg-fill-segment p-0.5"
      >
        {grantLevelsOf(kind).map((opt) => {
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
  );
}

const STATUS_DOT = "size-1.75 flex-none rounded-capsule";

function ServiceMark({ mark }: { readonly mark: string | undefined }) {
  return isBrandMark(mark) ? (
    <BrandMark brand={mark} className="text-fg" />
  ) : (
    <Plug aria-hidden="true" className="size-4 flex-none text-fg" />
  );
}

/**
 * The services of the catalog with the owner's connections to them. A connected row opens what this
 * Bot may do with it; any other row says why it is not connected and signs in.
 */
export function ConnectorServiceRows({
  api,
  rows,
  environmentId,
  botId,
}: {
  readonly api: ConnectorApi;
  readonly environmentId: string;
  readonly rows: readonly BotServiceRow[];
  readonly botId: string;
}) {
  const [signingIn, setSigningIn] = useState<string | null>(null);
  const [codeFor, setCodeFor] = useState<BotServiceRow | null>(null);
  const [detailsOf, setDetailsOf] = useState<string | null>(null);
  const { signIn, connectToken, disconnect, setGrant } = api;

  /** A connection that is signed in again keeps the grants of every Bot. */
  const signInRequest = (row: BotServiceRow) => ({
    connectorId: row.connectorId,
    botId,
    ...(row.connection && { reconnectConnectionId: row.connection.id }),
  });

  function handleToken(row: BotServiceRow, token: string) {
    if (!token) return;
    connectToken.mutate(
      { ...signInRequest(row), token },
      {
        onSuccess(res) {
          setSigningIn(null);
          toast.success(`Connected ${res.connection.displayName}`);
        },
        onError(error) {
          toast.error(
            connectorErrorText(error, `${row.name} did not accept this token. Check it and retry.`),
          );
        },
      },
    );
  }

  return (
    <div className="flex flex-col">
      {rows.map((row) => {
        const { name, connection } = row;
        const key = connection?.id ?? row.connectorId;
        const isOpen = signingIn === key;
        const active = connection?.status === "active";
        const detailsOpen = active && detailsOf === key;
        const grantLevel: ConnectionGrantLevel = row.grant?.level ?? "off";
        const toggleSignIn = () => setSigningIn(isOpen ? null : key);
        const account = connection?.externalAccountLabel;

        return (
          <div
            key={key}
            data-slot="settings-connector-row"
            data-connector-id={row.connectorId}
            data-status={connection?.status}
          >
            {active ? (
              <button
                type="button"
                aria-expanded={detailsOpen}
                data-slot="settings-connector-details-toggle"
                onClick={() => setDetailsOf(detailsOpen ? null : key)}
                className={BOT_SETTINGS_ROW_BUTTON_CLASS}
              >
                <ServiceMark mark={row.entry?.mark ?? row.connectorId} />
                <BotSettingsRowText title={name} />
                <span className="max-w-3/5 min-w-0 flex-none truncate text-body text-fg-subtle">
                  {account || formatConnectionStatus(connection.status)} ·{" "}
                  {formatGrantLevelLabel(grantLevel)}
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
                <ServiceMark mark={row.entry?.mark ?? row.connectorId} />
                <BotSettingsRowText
                  title={name}
                  sub={
                    connection?.status === "reauth_required" ? (
                      <>
                        <span
                          aria-hidden="true"
                          className={cn(STATUS_DOT, "bg-status-attention")}
                        />
                        <span className="truncate">
                          {[account, formatConnectionStatus(connection.status)]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </>
                    ) : undefined
                  }
                />
                {row.entry && (
                  <button
                    type="button"
                    data-slot="settings-connector-connect"
                    aria-expanded={isOpen}
                    onClick={toggleSignIn}
                    className={BOT_SETTINGS_PILL_ACTION_CLASS}
                  >
                    {connection?.status === "reauth_required" ? "Reconnect" : "Connect"}
                  </button>
                )}
              </div>
            )}

            {detailsOpen && (
              <div
                data-slot="settings-connector-details"
                className={BOT_SETTINGS_ROW_DETAILS_CLASS}
              >
                <GrantSelector
                  kind={connection.kind}
                  level={grantLevel}
                  disabled={setGrant.isPending}
                  onChangeLevel={(level) => setGrant.mutate({ connectionId: connection.id, level })}
                />
                <div className="flex justify-end gap-0.5">
                  {row.entry?.accessUrl !== undefined && (
                    <a
                      href={row.entry.accessUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={BOT_SETTINGS_TEXT_ACTION_CLASS}
                    >
                      Choose repositories…
                    </a>
                  )}
                  <button
                    type="button"
                    data-slot="settings-connector-reauth"
                    aria-expanded={isOpen}
                    onClick={toggleSignIn}
                    className={BOT_SETTINGS_TEXT_ACTION_CLASS}
                  >
                    Reconnect
                  </button>
                  <button
                    type="button"
                    aria-label={`Disconnect ${name}`}
                    data-slot="settings-connector-disconnect"
                    disabled={disconnect.isPending}
                    onClick={() =>
                      disconnect.mutate(connection.id, {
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

            {isOpen && row.entry && (
              <ConnectorAuthForm
                name={name}
                signIn={row.entry.signIn}
                oauthPending={signIn.isPending}
                tokenPending={connectToken.isPending}
                onOAuth={() =>
                  row.entry?.signIn.includes("device_code") ? setCodeFor(row) : signIn.mutate(row)
                }
                onSaveToken={(token) => handleToken(row, token)}
                onCancel={() => setSigningIn(null)}
              />
            )}
          </div>
        );
      })}
      {codeFor && (
        <DeviceSignInDialog
          environmentId={environmentId}
          request={signInRequest(codeFor)}
          name={codeFor.name}
          accessUrl={codeFor.entry?.accessUrl}
          onConnected={(connection) => {
            setCodeFor(null);
            setSigningIn(null);
            toast.success(`Connected ${connection.displayName}`);
          }}
          onClose={() => setCodeFor(null)}
        />
      )}
    </div>
  );
}
