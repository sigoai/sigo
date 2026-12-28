import type { ChatAppsPageState } from "@sigo/chat-apps/headless";
import { Check } from "lucide-react";

import { Button, Dialog, DialogContent, DialogTitle } from "../../ui/index.ts";
import { QrCode } from "../../ui/qr-code.tsx";
import {
  BOT_SETTINGS_FIELD_LABEL_CLASS,
  BOT_SETTINGS_INPUT_CLASS,
} from "./bot-settings-section.tsx";

/** The step that is open: a token, a pairing link, the access of a group, or a question. */
export function ChatAppsDialog({ page }: { readonly page: ChatAppsPageState }) {
  const { dialog } = page;
  return (
    <Dialog
      open={!!dialog}
      onOpenChange={(open) => {
        if (!open && !page.busy) page.close();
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
                    disabled={page.busy}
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
                  disabled={page.busy}
                  onChange={(event) => dialog.field?.edit(event.target.value)}
                />
              </label>
              <div className="space-y-1 text-label text-fg-subtle">
                <p role="status" className={page.problem ? "text-danger" : undefined}>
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
          {!dialog.field && page.problem && (
            <p role="alert" className="text-label text-danger">
              {page.problem}
            </p>
          )}
          <footer className="flex justify-end gap-2">
            {dialog.removeGroup && (
              <Button
                type="button"
                variant="ghost"
                disabled={page.busy}
                onClick={dialog.removeGroup}
              >
                Remove group...
              </Button>
            )}
            <Button variant="ghost" disabled={page.busy} type="button" onClick={page.close}>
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
                disabled={dialog.disabled || page.busy}
                onClick={dialog.confirm}
              >
                {dialog.label}
              </Button>
            )}
          </footer>
        </DialogContent>
      )}
    </Dialog>
  );
}
