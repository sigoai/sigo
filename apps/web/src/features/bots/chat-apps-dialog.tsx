import type { ChatAppsPageState } from "@sigo/chat-apps/headless";
import { Check, ChevronRight } from "lucide-react";

import { Button, Dialog, DialogContent, DialogTitle } from "../../ui/index.ts";
import { QrCode } from "../../ui/qr-code.tsx";
import {
  BOT_SETTINGS_FIELD_LABEL_CLASS,
  BOT_SETTINGS_INPUT_CLASS,
} from "./bot-settings-section.tsx";
import { ChatAppMark } from "./chat-app-mark.tsx";
import { LarkSetup } from "./lark-setup-dialog.tsx";

/** The step that is open: a token, a pairing link, the access of a group, the setup of Lark, or a question. */
export function ChatAppsDialog({ page }: { readonly page: ChatAppsPageState }) {
  const { dialog, setup } = page;
  return (
    <Dialog
      open={!!dialog || !!setup}
      onOpenChange={(open) => {
        if (!open && !page.busy) page.close();
      }}
      closeOnRouteChange={false}
    >
      {(dialog || setup) && (
        <DialogContent
          size={dialog?.destructive ? "sm" : "default"}
          showCloseButton={false}
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            if (dialog?.destructive && event.target instanceof HTMLElement) {
              event.preventDefault();
              event.target.focus();
            }
          }}
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto bg-surface-popover p-6"
          onInteractOutside={(event) => event.preventDefault()}
        >
          {setup && <LarkSetup view={setup} busy={page.busy} />}
          {dialog && <Question page={page} dialog={dialog} />}
        </DialogContent>
      )}
    </Dialog>
  );
}

function Question({
  page,
  dialog,
}: {
  readonly page: ChatAppsPageState;
  readonly dialog: NonNullable<ChatAppsPageState["dialog"]>;
}) {
  return (
    <>
      <DialogTitle className="m-0 text-title font-semibold">{dialog.title}</DialogTitle>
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
      {dialog.apps && (
        <div className="-mx-3 -mt-1 flex flex-col">
          {dialog.apps.map((choice) => (
            <button
              key={choice.app}
              type="button"
              onClick={choice.choose}
              className="flex min-h-12 cursor-pointer items-center gap-3 rounded-row border-0 bg-transparent px-3 py-2.5 text-left text-body font-medium text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              <ChatAppMark app={choice.app} />
              <span className="min-w-0 flex-1">
                {choice.name}
                <span className="mt-0.5 block text-label font-normal text-pretty text-fg-subtle">
                  {choice.detail}
                </span>
              </span>
              <ChevronRight aria-hidden="true" className="size-3.5 flex-none text-fg-subtle" />
            </button>
          ))}
        </div>
      )}
      {dialog.field && (
        <>
          {dialog.field.guide && (
            <a
              href={dialog.field.guide.url}
              target="_blank"
              rel="noreferrer"
              className="text-body font-medium text-fg underline"
            >
              {dialog.field.guide.label}
            </a>
          )}
          <label className={BOT_SETTINGS_FIELD_LABEL_CLASS}>
            {dialog.field.label}
            <input
              type="password"
              autoComplete="off"
              placeholder={dialog.field.placeholder}
              className={BOT_SETTINGS_INPUT_CLASS}
              autoFocus
              value={dialog.field.value}
              disabled={page.busy}
              onChange={(event) => dialog.field?.edit(event.target.value)}
            />
          </label>
          <div className="space-y-1 text-label text-fg-subtle">
            <p role="status" className={dialog.field.bad ? "text-danger" : undefined}>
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
          <Button type="button" variant="ghost" disabled={page.busy} onClick={dialog.removeGroup}>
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
        ) : dialog.label ? (
          <Button
            type="button"
            variant={dialog.destructive ? "destructive" : dialog.disabled ? "secondary" : "primary"}
            disabled={dialog.disabled || page.busy}
            onClick={dialog.confirm}
          >
            {dialog.label}
          </Button>
        ) : null}
      </footer>
    </>
  );
}
