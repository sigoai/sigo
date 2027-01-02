import { deleteBot } from "@sigo/bots/client";
import type { BotSummary } from "@sigo/bots/contract";
import { useNavigate } from "@tanstack/react-router";
import { EyeOff, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  toast,
} from "../../ui/index.ts";
import { useAccountInbox } from "../inbox/account-inbox.ts";
import { CloseDialog } from "../workbench/close-dialog.tsx";
import { forgetBotWork } from "./bot-drafts.ts";
import { botOutgoing } from "./bot-outgoing-storage.ts";

/** The sidebar can delete a Bot on another computer without opening its conversation. */
export function DeleteBot({
  bot,
  selected,
  onClose,
}: {
  bot: BotSummary;
  selected: boolean;
  onClose: () => void;
}) {
  const { clientFor } = useAccountInbox();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const { environmentId, id, name } = bot;
  function confirm() {
    if (busy) return;
    setBusy(true);
    const { connectedRpc, target } = clientFor(environmentId);
    void deleteBot(connectedRpc, id, AbortSignal.timeout(20_000)).then(
      () => {
        forgetBotWork({ environmentId, botId: id });
        if (target.via === "relay") botOutgoing(target.service.origin, environmentId, id).forget();
        if (selected) void navigate({ to: "/" });
        onClose();
      },
      () => {
        toast.error("Could not confirm deletion. Check the Bots list before trying again.");
        onClose();
      },
    );
  }
  return (
    <CloseDialog
      title={`Delete ${name}?`}
      action="Delete Bot"
      question="Its Tasks are assigned to you. Work in progress continues. Its conversation and memory are deleted."
      busy={busy}
      onAnswer={(yes) => (yes ? confirm() : onClose())}
    />
  );
}
export function BotMenu({
  bot,
  selected,
  offline,
  actions,
  children: link,
}: {
  bot: BotSummary;
  selected: boolean;
  offline: boolean;
  actions: BotActions | undefined;
  children: ReactNode;
}) {
  const [deleting, setDeleting] = useState(false);
  if (!actions) return link;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{link}</ContextMenuTrigger>
      <ContextMenuContent aria-label={bot.name}>
        <ContextMenuItem disabled={!actions.newBot} onSelect={actions.newBot}>
          <Plus aria-hidden="true" />
          New Bot
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => actions.hide(`${bot.environmentId}:${bot.id}`)}>
          <EyeOff aria-hidden="true" />
          Hide from sidebar
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={offline} onSelect={() => setDeleting(true)}>
          <Trash2 aria-hidden="true" />
          Delete…{offline && " (Offline)"}
        </ContextMenuItem>
      </ContextMenuContent>
      {deleting && <DeleteBot bot={bot} selected={selected} onClose={() => setDeleting(false)} />}
    </ContextMenu>
  );
}

export interface BotActions {
  readonly newBot: (() => void) | undefined;
  readonly hide: (id: string) => void;
}
