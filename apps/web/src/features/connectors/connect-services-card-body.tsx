import {
  connectServicesSettingDetailsSchema,
  type FirstPartyConnectorId,
} from "@sigo/connectors/contract";
import { projectBotConnectedServices } from "@sigo/connectors/headless";
import { Check, ExternalLink, KeyRound } from "lucide-react";
import { useState } from "react";

import { Button, cn, toast } from "../../ui/index.ts";
import { leaveApp, pageOrigin } from "../account/page-location.ts";
import { savePendingConnectorOAuth, useBotConnectors } from "./connectors-api.ts";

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

  const { data, isLoading, startOAuth, connectToken, setGrant } = useBotConnectors(
    environmentId,
    botId,
  );
  const [activeConnector, setActiveConnector] = useState<FirstPartyConnectorId | null>(null);
  const [tokenDraft, setTokenDraft] = useState("");
  const [apiBaseDraft, setApiBaseDraft] = useState("");

  if (isLoading || !data) {
    return (
      <div
        data-slot="connect-services-list"
        className="rounded-inner bg-surface-card-dim px-3 py-2 text-label leading-4.5 text-fg-subtle ring-1 ring-line-hair"
      >
        Loading services…
      </div>
    );
  }

  const { firstParty } = projectBotConnectedServices(data, botId, filterIds);

  function handleOAuth(connectorId: FirstPartyConnectorId) {
    const returnTo = `${pageOrigin()}/oauth/callback`;
    startOAuth.mutate(
      {
        connectorId,
        botId,
        returnTo,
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
          toast.error("Could not start OAuth authorization.");
        },
      },
    );
  }

  function handleTokenSubmit(connectorId: FirstPartyConnectorId) {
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
          setTokenDraft("");
          setApiBaseDraft("");
          setActiveConnector(null);
          toast.success(
            res.updatedExisting
              ? `Re-authorized ${res.connection.displayName}`
              : `Connected ${res.connection.displayName}`,
          );
        },
        onError() {
          toast.error("Token verification failed. Check the token and try again.");
        },
      },
    );
  }

  return (
    <div
      data-slot="connect-services-list"
      className="flex flex-col overflow-hidden rounded-inner bg-surface-card-dim ring-1 ring-line-hair"
    >
      {firstParty.map((row, index) => {
        const isOpen = activeConnector === row.manifest.id;
        const envHasActive = row.connection !== undefined && row.connection.status === "active";

        return (
          <div
            key={row.manifest.id}
            data-slot="connect-service-row"
            data-connector-id={row.manifest.id}
            className={cn("flex flex-col", index > 0 && "border-t border-line-hair")}
          >
            <div className="flex items-center gap-2.5 px-2.5 py-2">
              <span className="grid size-6 flex-none place-items-center rounded-tile bg-fill-segment text-label font-semibold text-fg-muted">
                {row.manifest.shortCode}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium text-fg">{row.manifest.name}</span>
                <span className="truncate text-label text-fg-subtle">
                  {row.connection && row.connection.status === "active"
                    ? `${row.connection.externalAccountLabel} · encrypted on this computer`
                    : row.manifest.summary}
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
                        ownWriteAuto: true,
                      },
                      {
                        onSuccess() {
                          toast.success(`Granted ${row.manifest.name} access to this Bot.`);
                        },
                      },
                    )
                  }
                  className="inline-flex h-7 flex-none cursor-pointer items-center justify-center rounded-capsule border-0 bg-surface-popover px-3 text-label font-medium text-fg shadow-rest ring-1 ring-line-hair hover:bg-fill-hover disabled:opacity-50"
                >
                  Enable
                </button>
              ) : (
                <button
                  type="button"
                  disabled={disabled}
                  data-slot="connect-service-button"
                  onClick={() => {
                    setActiveConnector(isOpen ? null : row.manifest.id);
                    setTokenDraft("");
                    setApiBaseDraft("");
                  }}
                  className="inline-flex h-7 flex-none cursor-pointer items-center justify-center rounded-capsule border-0 bg-surface-popover px-3 text-label font-medium text-fg shadow-rest ring-1 ring-line-hair hover:bg-fill-hover disabled:opacity-50"
                >
                  {isOpen ? "Close" : "Connect"}
                </button>
              )}
            </div>

            {isOpen && !disabled && (
              <div
                data-slot="connect-service-form"
                className="flex flex-col gap-2 border-t border-line-hair bg-surface-card px-3 py-2.5"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="small"
                    variant="secondary"
                    disabled={startOAuth.isPending}
                    data-slot="connect-oauth-button"
                    onClick={() => handleOAuth(row.manifest.id)}
                  >
                    <ExternalLink aria-hidden="true" className="size-3.5" />
                    <span>Authorize with {row.manifest.name} OAuth</span>
                  </Button>
                  <span className="text-label text-fg-subtle">
                    or paste an API token stored encrypted on this computer
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    value={tokenDraft}
                    onChange={(event) => setTokenDraft(event.target.value)}
                    aria-label={`${row.manifest.name} API token`}
                    placeholder={`Paste ${row.manifest.name} token…`}
                    data-slot="connect-token-input"
                    className="h-7 min-w-0 flex-1 rounded-capsule border-0 bg-surface-popover px-3 text-label text-fg ring-1 ring-line-hair outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
                  />
                  <Button
                    type="button"
                    size="small"
                    variant="primary"
                    disabled={connectToken.isPending || !tokenDraft.trim()}
                    data-slot="connect-token-submit"
                    onClick={() => handleTokenSubmit(row.manifest.id)}
                  >
                    <KeyRound aria-hidden="true" className="size-3.5" />
                    <span>Connect</span>
                  </Button>
                </div>
                <input
                  type="url"
                  value={apiBaseDraft}
                  onChange={(event) => setApiBaseDraft(event.target.value)}
                  aria-label={`${row.manifest.name} API base URL (optional)`}
                  placeholder={`Optional self-hosted API URL (default: ${row.manifest.defaultApiBaseUrl})`}
                  data-slot="connect-api-url-input"
                  className="h-7 rounded-capsule border-0 bg-surface-popover px-3 font-mono text-label text-fg ring-1 ring-line-hair outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
