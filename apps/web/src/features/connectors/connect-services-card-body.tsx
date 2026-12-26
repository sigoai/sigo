import { connectServicesSettingDetailsSchema } from "@sigo/connectors/contract";
import {
  connectorErrorText,
  CONNECTORS_UNREADABLE,
  formatConnectionStatus,
  listConnectionRows,
  projectBotConnectors,
  type BotServiceRow,
  type ConnectionView,
  type ConnectorCatalogEntry,
} from "@sigo/connectors/headless";
import { Check, ExternalLink, KeyRound } from "lucide-react";
import { useState } from "react";

import { Button, cn, toast } from "../../ui/index.ts";
import { useBotConnectors } from "./connectors-api.ts";
import { ConnectorDialog } from "./dialog/connector-dialog.tsx";
import { useConnectorDialog } from "./dialog/use-connector-dialog.ts";
import { useComputerFacts } from "./use-computer-facts.ts";

/**
 * Inline `Connect services` body for a conversational `SettingsCard` (`settingKind: "connect"`),
 * matching `docs/design/BotDecisionCard.dc.html` (`isConnect`).
 * Reusable across first-run onboarding, conversational requests, and Stage 5 Routines setup.
 */
export function ConnectServicesCardBody({
  environmentId,
  botId,
  details,
  disabled = false,
}: {
  readonly environmentId: string;
  readonly botId: string;
  readonly details?: Record<string, unknown> | undefined;
  readonly disabled?: boolean | undefined;
}) {
  const parsedDetails = connectServicesSettingDetailsSchema.safeParse(details);
  const filterIds = parsedDetails.success ? parsedDetails.data.connectorIds : undefined;

  const api = useBotConnectors(environmentId, botId);
  const { data, error, connectToken, setGrant } = api;
  const { computerName } = useComputerFacts(environmentId);
  const dialog = useConnectorDialog({
    api,
    bot: { id: botId },
    computerName,
    onMade: () => setActiveKey(null),
  });
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [tokenDraft, setTokenDraft] = useState("");

  if (!data) {
    return (
      <div
        data-slot="connect-services-list"
        className="rounded-inner bg-surface-card-dim px-3 py-2 text-body-sm text-fg-subtle ring-1 ring-line-hair"
      >
        {error ? CONNECTORS_UNREADABLE : "Loading services…"}
      </div>
    );
  }

  const { services } = projectBotConnectors(data, botId, filterIds);

  /** A connection that is signed in again keeps the grants of every Bot. */
  const signInRequest = (row: BotServiceRow) => ({
    connectorId: row.connectorId,
    botId,
    ...(row.connection && { reconnectConnectionId: row.connection.id }),
  });

  function signIn(entry: ConnectorCatalogEntry, connection: ConnectionView | undefined) {
    const reconnect =
      connection &&
      data &&
      listConnectionRows(data).find((item) => item.connection.id === connection.id);
    dialog.signIn({ entry, reconnect });
  }

  function handleTokenSubmit(row: BotServiceRow) {
    const token = tokenDraft.trim();
    if (!token) return;
    connectToken.mutate(
      { ...signInRequest(row), token },
      {
        onSuccess(res) {
          setTokenDraft("");
          setActiveKey(null);
          toast.success(`Connected ${res.connection.displayName}`);
        },
        onError(failure) {
          toast.error(
            connectorErrorText(
              failure,
              `${row.name} did not accept this token. Check it and retry.`,
            ),
          );
        },
      },
    );
  }

  return (
    <>
      <div
        data-slot="connect-services-list"
        className="flex flex-col overflow-hidden rounded-inner bg-surface-card-dim ring-1 ring-line-hair"
      >
        {services.map((row, index) => {
          const key = row.connection?.id ?? row.connectorId;
          const isOpen = activeKey === key;
          const envHasActive = row.connection !== undefined && row.connection.status === "active";

          return (
            <div
              key={key}
              data-slot="connect-service-row"
              data-connector-id={row.connectorId}
              className={cn("flex flex-col", index > 0 && "border-t border-line-hair")}
            >
              <div className="flex items-center gap-2.5 px-2.5 py-2">
                <span className="grid size-6 flex-none place-items-center rounded-tile bg-fill-segment text-label font-semibold text-fg-muted">
                  {row.name.slice(0, 1)}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium text-fg">{row.name}</span>
                  <span className="truncate text-label text-fg-subtle">
                    {row.connection && row.connection.status === "active"
                      ? [row.connection.externalAccountLabel, "encrypted on this computer"]
                          .filter(Boolean)
                          .join(" · ")
                      : row.connection?.status === "reauth_required"
                        ? formatConnectionStatus(row.connection.status)
                        : row.entry?.description}
                  </span>
                </span>
                {row.connectedForBot ? (
                  <span
                    data-slot="connect-service-connected"
                    className="inline-flex flex-none items-center gap-1 text-label text-fg-muted"
                  >
                    <Check aria-hidden="true" className="size-3.5 text-status-done" />
                    <span>Connected</span>
                  </span>
                ) : envHasActive && row.connection ? (
                  <button
                    type="button"
                    disabled={disabled || setGrant.isPending}
                    data-slot="connect-service-grant-button"
                    onClick={() =>
                      setGrant.mutate(
                        {
                          connectionId: row.connection!.id,
                          level: "write",
                        },
                        {
                          onSuccess() {
                            toast.success(`Granted ${row.name} access to this Bot.`);
                          },
                        },
                      )
                    }
                    className="inline-flex h-7 flex-none cursor-pointer items-center justify-center rounded-capsule border-0 bg-surface-popover px-3 text-label font-medium text-fg shadow-rest ring-1 ring-line-hair hover:bg-fill-hover disabled:opacity-50"
                  >
                    Enable
                  </button>
                ) : row.entry ? (
                  <button
                    type="button"
                    disabled={disabled}
                    data-slot="connect-service-button"
                    onClick={() => {
                      setActiveKey(isOpen ? null : key);
                      setTokenDraft("");
                    }}
                    className="inline-flex h-7 flex-none cursor-pointer items-center justify-center rounded-capsule border-0 bg-surface-popover px-3 text-label font-medium text-fg shadow-rest ring-1 ring-line-hair hover:bg-fill-hover disabled:opacity-50"
                  >
                    {isOpen ? "Close" : "Connect"}
                  </button>
                ) : null}
              </div>

              {isOpen && !disabled && (
                <div
                  data-slot="connect-service-form"
                  className="flex flex-col gap-2 border-t border-line-hair bg-surface-card px-3 py-2.5"
                >
                  {row.entry?.signIn.includes("oauth") && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="small"
                        variant="secondary"
                        data-slot="connect-oauth-button"
                        onClick={() => row.entry && signIn(row.entry, row.connection)}
                      >
                        <ExternalLink aria-hidden="true" className="size-3.5" />
                        <span>Authorize with {row.name} OAuth</span>
                      </Button>
                      <span className="text-caption text-fg-subtle">
                        or paste an API token stored encrypted on this computer
                      </span>
                    </div>
                  )}
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      value={tokenDraft}
                      onChange={(event) => setTokenDraft(event.target.value)}
                      aria-label={`${row.name} API token`}
                      placeholder={`Paste ${row.name} token…`}
                      data-slot="connect-token-input"
                      className="h-7 min-w-0 flex-1 rounded-capsule border-0 bg-surface-popover px-3 text-body-sm text-fg ring-1 ring-line-hair outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
                    />
                    <Button
                      type="button"
                      size="small"
                      variant="primary"
                      disabled={connectToken.isPending || !tokenDraft.trim()}
                      data-slot="connect-token-submit"
                      onClick={() => handleTokenSubmit(row)}
                    >
                      <KeyRound aria-hidden="true" className="size-3.5" />
                      <span>Connect</span>
                    </Button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <ConnectorDialog flow={dialog} />
    </>
  );
}
