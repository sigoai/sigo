import {
  disconnectQuestion,
  formatGrantLevelLabel,
  type ConnectionRow,
  type ConnectionUse,
} from "@sigo/connectors/headless";
import type { KeyboardEvent } from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  BotAvatar,
  Button,
  cn,
} from "../../../ui/index.ts";
import { isApple } from "../../keyboard/shortcuts.ts";
import { UNKNOWN_BOT } from "./computer-group.tsx";
import type { ConnectorBot } from "./connectors-page-view.tsx";

const ACTION = "h-8 gap-2 px-3.5 text-body";

/** Ends a sign-in for every Bot, after naming them (rule D10). There is no `Undo`. */
export function DisconnectDialog({
  row,
  uses,
  computerName,
  bots,
  busy,
  problem,
  onConfirm,
  onCancel,
  onClosed,
}: {
  readonly row: ConnectionRow;
  readonly uses: readonly ConnectionUse[];
  readonly computerName: string;
  readonly bots: ReadonlyMap<string, ConnectorBot>;
  readonly busy: boolean;
  /** Why the last try did not work. */
  readonly problem?: string | undefined;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  /** Gives the keyboard back. */
  readonly onClosed: () => void;
}) {
  const { title, body } = disconnectQuestion(row, computerName, uses.length);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Enter" || !(isApple ? event.metaKey : event.ctrlKey)) return;
    event.preventDefault();
    if (!busy) onConfirm();
  }

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogContent
        data-slot="disconnect-dialog"
        onKeyDown={onKeyDown}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
        className="bg-surface-float gap-0 border-0 p-6 text-body leading-5 shadow-modal ring-[0.5px] ring-line data-[size=default]:sm:max-w-100"
      >
        <AlertDialogTitle className="m-0 text-title leading-6 font-semibold text-pretty">
          {title}
        </AlertDialogTitle>
        <AlertDialogDescription className="m-0 mt-1 text-body leading-5 text-pretty">
          {body}
        </AlertDialogDescription>
        {uses.length > 0 && (
          <ul aria-label="Bots that lose it" className="m-0 mt-3 flex list-none flex-col p-0">
            {uses.map(({ botId, level }) => {
              const bot = bots.get(botId);
              return (
                <li
                  key={botId}
                  className="flex min-h-9 items-center gap-2.5 border-line not-first:border-t"
                >
                  {bot && <BotAvatar seed={bot.avatar.seed} tone={bot.avatar.tone} size="xs" />}
                  <span className="min-w-0 flex-1 truncate">{bot?.name ?? UNKNOWN_BOT}</span>
                  <span className="flex-none text-fg-subtle">{formatGrantLevelLabel(level)}</span>
                </li>
              );
            })}
          </ul>
        )}
        {problem !== undefined && (
          <p role="alert" className="m-0 mt-4 text-label text-pretty text-danger">
            {problem}
          </p>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <AlertDialogCancel variant="ghost" className={cn(ACTION, "font-normal text-fg-muted")}>
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            loading={busy}
            onClick={onConfirm}
            data-slot="disconnect-confirm"
            className={cn(ACTION, "disabled:opacity-100")}
          >
            {busy ? "Disconnecting…" : "Disconnect"}
            {!busy && (
              <span aria-hidden="true" className="text-label font-normal opacity-60">
                {isApple ? "⌘⏎" : "Ctrl ⏎"}
              </span>
            )}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
