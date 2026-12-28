import { useBotChatAccounts, useTelegramSetup } from "@sigo/chat-apps/headless";
import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import { Check, ChevronDown, Send } from "lucide-react";

import { Button, Dialog, DialogContent, DialogTitle } from "../../ui/index.ts";
import { QrCode } from "../../ui/qr-code.tsx";
import {
  BOT_SETTINGS_FIELD_LABEL_CLASS,
  BOT_SETTINGS_INPUT_CLASS,
  BOT_SETTINGS_ROW_CLASS,
  BOT_SETTINGS_TEXT_ACTION_CLASS,
  BotSettingsRowText,
  BotSettingsSection,
} from "./bot-settings-section.tsx";

interface Props {
  readonly rpc: DaemonRpcClient;
  readonly environmentKey: string;
  readonly bot: { readonly id: string; readonly name: string };
  readonly computerName: string;
  readonly offline: boolean;
  readonly onTryAgain: () => void;
}

export function ChatAppsSection({
  rpc,
  environmentKey,
  bot,
  computerName,
  offline,
  onTryAgain,
}: Props) {
  const api = useBotChatAccounts(environmentKey, rpc, bot.id, !offline);
  const flow = useTelegramSetup(api, { botName: bot.name, computerName, offline, onTryAgain });
  const { account, dialog, notice, row } = flow;
  return (
    <BotSettingsSection label="Chat apps">
      <div className="rounded-card bg-surface-group">
        <div className={BOT_SETTINGS_ROW_CLASS}>
          {account ? (
            <>
              <Send aria-hidden="true" className="size-4 shrink-0" />
              <BotSettingsRowText title="Telegram" sub={`@${account.username}`} />
              <span role="status" className="flex items-center gap-1 text-label text-fg-muted">
                {row.connected && (
                  <span aria-hidden="true" className="size-1.5 rounded-capsule bg-status-done" />
                )}
                {row.status}
              </span>
            </>
          ) : flow.add ? (
            <>
              <BotSettingsRowText title="No chat apps yet" />
              <button type="button" className={BOT_SETTINGS_TEXT_ACTION_CLASS} onClick={flow.add}>
                Add chat app
              </button>
            </>
          ) : (
            row.status
          )}
        </div>
        {row.help && (
          <div className="px-2 pb-2 text-label text-fg-muted">
            <p className="m-0">{row.help}</p>
            {row.action && (
              <button
                type="button"
                disabled={flow.busy}
                className={BOT_SETTINGS_TEXT_ACTION_CLASS}
                onClick={row.action}
              >
                {row.label}
              </button>
            )}
          </div>
        )}
        {account && account.groups.length > 0 && (
          <div className="mx-2 border-t border-line-hair py-2">
            <h2 className="text-label font-semibold text-fg-subtle">Allowed groups</h2>
            {account.groups.map((group) => {
              const access = group.access === "read" ? "Can read" : "Answer only";
              return (
                <div key={group.id} className="border-b border-line-hair last:border-b-0">
                  <div className="flex min-h-11 items-center gap-2 py-1 text-body text-fg">
                    <bdi className="min-w-0 flex-1 break-words">{group.name}</bdi>
                    <button
                      type="button"
                      className={BOT_SETTINGS_TEXT_ACTION_CLASS}
                      aria-haspopup="dialog"
                      aria-label={`${group.name} access, ${access}`}
                      disabled={offline || flow.busy || api.accounts.isError}
                      onClick={() => flow.editGroup(group)}
                    >
                      {access}
                      <ChevronDown aria-hidden="true" className="size-3" />
                    </button>
                  </div>
                  {group.changeModel && (
                    <>
                      <p className="text-label text-danger">
                        {bot.name} cannot use this model in groups.
                      </p>
                      <button
                        type="button"
                        disabled={offline}
                        className={BOT_SETTINGS_TEXT_ACTION_CLASS}
                        onClick={() =>
                          document
                            .querySelector<HTMLElement>('[data-slot="bot-model-settings"]')
                            ?.scrollIntoView({ block: "start" })
                        }
                      >
                        Change model
                      </button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {flow.remove && (
          <div className="mx-2 border-t border-line-hair py-1">
            <button
              type="button"
              disabled={offline || flow.busy || api.accounts.isError}
              className={BOT_SETTINGS_TEXT_ACTION_CLASS}
              onClick={flow.remove}
            >
              Remove...
            </button>
          </div>
        )}
      </div>
      {!dialog && flow.problem && (
        <p role="alert" className="text-label text-danger">
          {flow.problem}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-2 text-label text-fg-muted">
          {notice}
        </p>
      )}
      <Dialog
        open={!!dialog}
        onOpenChange={(open) => {
          if (!open && !flow.busy) flow.close();
        }}
        closeOnRouteChange={false}
      >
        {dialog && (
          <DialogContent
            size={dialog.destructive ? "sm" : "default"}
            showCloseButton={false}
            aria-describedby={undefined}
            onOpenAutoFocus={(event) => {
              if (dialog.destructive && event.target instanceof HTMLElement) {
                event.preventDefault();
                event.target.focus();
              }
            }}
            className="max-h-[calc(100dvh-2rem)] overflow-y-auto bg-surface-popover p-6"
            onInteractOutside={(event) => event.preventDefault()}
          >
            <DialogTitle className="text-title font-semibold">{dialog.title}</DialogTitle>
            <p className="m-0 text-body text-fg-muted">{dialog.lead}</p>
            {dialog.choices && (
              <div role="radiogroup" aria-label="Group access">
                {dialog.choices.map((choice) => (
                  <label
                    key={choice.name}
                    className="flex min-h-12 cursor-pointer items-center gap-3 rounded-row px-3 py-2.5 text-body text-fg has-checked:bg-fill-selected has-focus-visible:ring-2 has-focus-visible:ring-line-focus"
                  >
                    <input
                      className="sr-only"
                      type="radio"
                      name="groupAccess"
                      checked={choice.checked}
                      disabled={flow.busy}
                      onChange={choice.choose}
                    />
                    <span className="min-w-0 flex-1">
                      {choice.name}
                      <span className="block text-label text-fg-muted">{choice.detail}</span>
                    </span>
                    {choice.checked && <Check aria-hidden="true" className="size-4" />}
                  </label>
                ))}
              </div>
            )}
            {dialog.field && (
              <>
                <a
                  href="https://t.me/BotFather"
                  target="_blank"
                  rel="noreferrer"
                  className="text-body font-medium text-fg underline"
                >
                  Open BotFather
                </a>
                <label className={BOT_SETTINGS_FIELD_LABEL_CLASS}>
                  Bot token
                  <input
                    type="password"
                    autoComplete="off"
                    placeholder="Paste the token"
                    className={BOT_SETTINGS_INPUT_CLASS}
                    autoFocus
                    value={dialog.field.token}
                    disabled={flow.busy}
                    onChange={(event) => dialog.field?.edit(event.target.value)}
                  />
                </label>
                <div className="space-y-1 text-label text-fg-subtle">
                  <p role="status" className={flow.problem ? "text-danger" : undefined}>
                    {dialog.field.help}
                  </p>
                  {dialog.field.disclosure.map((text) => (
                    <p key={text}>{text}</p>
                  ))}
                </div>
              </>
            )}
            {dialog.url && (
              <div className="flex flex-col items-center gap-2 text-center text-label text-fg-subtle">
                <QrCode link={dialog.url} label="QR code for pairing with Telegram" />
                Scan on another device or open Telegram here. The link works once, for 10 minutes.
              </div>
            )}
            {!dialog.field && flow.problem && (
              <p role="alert" className="text-label text-danger">
                {flow.problem}
              </p>
            )}
            <footer className="flex justify-end gap-2">
              {dialog.removeGroup && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={flow.busy}
                  onClick={dialog.removeGroup}
                >
                  Remove group...
                </Button>
              )}
              <Button variant="ghost" disabled={flow.busy} type="button" onClick={flow.close}>
                Cancel
              </Button>
              {dialog.url ? (
                <a
                  href={dialog.url}
                  onClick={dialog.confirm}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-capsule bg-fill-primary px-4 py-2 text-body text-fg-on-primary no-underline"
                >
                  {dialog.label}
                </a>
              ) : (
                <Button
                  type="button"
                  variant={
                    dialog.destructive ? "destructive" : dialog.disabled ? "secondary" : "primary"
                  }
                  disabled={dialog.disabled || flow.busy}
                  onClick={dialog.confirm}
                >
                  {dialog.label}
                </Button>
              )}
            </footer>
          </DialogContent>
        )}
      </Dialog>
    </BotSettingsSection>
  );
}
