import { ChevronRight, ExternalLink } from "lucide-react";
import { useState } from "react";

import { Button, cn } from "../../ui/index.ts";
import {
  BOT_SETTINGS_FIELD_LABEL_CLASS,
  BOT_SETTINGS_INPUT_CLASS,
} from "../bots/bot-settings-section.tsx";

/**
 * Connect / Re-authorize form under a Connected services row (decision 0137): OAuth first, an API
 * token behind `Use an API token instead`.
 */
export function ConnectorAuthForm({
  name,
  oauthPending,
  tokenPending,
  onOAuth,
  onSaveToken,
  onCancel,
}: {
  readonly name: string;
  readonly oauthPending: boolean;
  readonly tokenPending: boolean;
  /** `apiBase` is the trimmed optional API URL override, empty when unset. */
  readonly onOAuth: (apiBase: string) => void;
  readonly onSaveToken: (token: string, apiBase: string) => void;
  readonly onCancel: () => void;
}) {
  const [tokenOpen, setTokenOpen] = useState(false);
  const [token, setToken] = useState("");
  const [apiBase, setApiBase] = useState("");

  return (
    <div data-slot="settings-connector-auth-form" className="flex flex-col gap-2.5 px-3 pb-3">
      <Button
        type="button"
        variant="primary"
        disabled={oauthPending}
        data-slot="settings-connector-oauth"
        onClick={() => onOAuth(apiBase.trim())}
        className="w-full"
      >
        <ExternalLink aria-hidden="true" className="size-3.5" />
        <span>Connect with {name}</span>
      </Button>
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
          <label className="flex flex-col gap-1.25">
            <span className={BOT_SETTINGS_FIELD_LABEL_CLASS}>API URL (optional)</span>
            <input
              type="url"
              value={apiBase}
              onChange={(event) => setApiBase(event.target.value)}
              data-slot="settings-connector-url-input"
              className={cn(BOT_SETTINGS_INPUT_CLASS, "font-mono")}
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
              onClick={() => onSaveToken(token.trim(), apiBase.trim())}
            >
              Save token
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
