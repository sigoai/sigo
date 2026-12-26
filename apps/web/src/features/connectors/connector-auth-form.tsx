import type { ConnectorSignInMethod } from "@sigo/connectors/contract";
import { ChevronRight, ExternalLink } from "lucide-react";
import { useState } from "react";

import { Button, cn } from "../../ui/index.ts";
import {
  BOT_SETTINGS_FIELD_LABEL_CLASS,
  BOT_SETTINGS_INPUT_CLASS,
} from "../bots/bot-settings-section.tsx";

/**
 * Sign-in form under a Connectors row (decision 0137): the service's own page first, an API token behind
 * `Use an API token instead`. A service that only takes a token opens on it.
 */
export function ConnectorAuthForm({
  name,
  signIn,
  oauthPending,
  tokenPending,
  onOAuth,
  onSaveToken,
  onCancel,
}: {
  readonly name: string;
  readonly signIn: readonly ConnectorSignInMethod[];
  readonly oauthPending: boolean;
  readonly tokenPending: boolean;
  readonly onOAuth: () => void;
  readonly onSaveToken: (token: string) => void;
  readonly onCancel: () => void;
}) {
  const oauth = signIn.includes("oauth") || signIn.includes("device_code");
  const [tokenOpen, setTokenOpen] = useState(!oauth);
  const [token, setToken] = useState("");

  return (
    <div data-slot="settings-connector-auth-form" className="flex flex-col gap-2.5 px-3 pb-3">
      {oauth && (
        <Button
          type="button"
          variant="primary"
          disabled={oauthPending}
          data-slot="settings-connector-oauth"
          onClick={onOAuth}
          className="w-full"
        >
          <ExternalLink aria-hidden="true" className="size-3.5" />
          <span>Connect with {name}</span>
        </Button>
      )}
      {oauth && signIn.includes("token") && (
        <button
          type="button"
          aria-expanded={tokenOpen}
          data-slot="settings-connector-token-toggle"
          onClick={() => setTokenOpen((open) => !open)}
          className="inline-flex cursor-pointer items-center gap-1 self-start rounded-inner border-0 bg-transparent p-0 text-label font-medium text-accent outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          Use an API token instead
          <ChevronRight
            aria-hidden="true"
            className={cn("size-3 flex-none transition-transform", tokenOpen && "rotate-90")}
          />
        </button>
      )}
      {tokenOpen && (
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1.25">
            <span className={BOT_SETTINGS_FIELD_LABEL_CLASS}>API token</span>
            <input
              type="password"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              data-slot="settings-connector-token-input"
              className={BOT_SETTINGS_INPUT_CLASS}
            />
          </label>
          <div className="flex justify-end gap-1.5">
            <Button type="button" size="small" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            <Button
              type="button"
              size="small"
              variant="primary"
              disabled={tokenPending || !token.trim()}
              data-slot="settings-connector-token-save"
              onClick={() => onSaveToken(token.trim())}
            >
              Save token
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
