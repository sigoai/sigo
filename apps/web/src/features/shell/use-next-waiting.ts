import { askDecision, type AccountOwnerAsk } from "@sigo/bots/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { botLink } from "../bots/bot-links.ts";
import { terminalRouteLink } from "../environment/computer-links.ts";
import type { ComputerInboxes } from "../inbox/account-inbox.ts";
import type { ApprovalThing } from "../inbox/approval-card.tsx";
import { answerPlace, nextWaiting, type WaitingThing } from "../inbox/waiting.ts";
import { useShortcut } from "../keyboard/shortcuts.ts";
import { workspaceInboxItemElementId } from "../workspaces/workspace-inbox-items.tsx";
import { taskLink } from "../workspaces/workspaces-links.ts";
import type { useShellLocalTasks } from "./use-shell-local-tasks.tsx";

/** The Task whose card answers it. */
function cardOf({ environmentId, botId, task }: AccountOwnerAsk) {
  return task && { environmentId, botId, taskId: task.id };
}

/** The conversation, at what is asked. */
function conversationLink(ask: AccountOwnerAsk) {
  const decision = askDecision(ask);
  return { ...botLink(ask.environmentId, ask.botId), search: decision ? { decision } : {} };
}

/**
 * `Next that needs you`: opens the things of the one list in turn, each where it is answered (decision 0227).
 */
export function useNextWaiting(
  things: readonly WaitingThing[],
  {
    href,
    terminal,
    mark,
    openCard,
    openApproval,
    requests,
  }: {
    /** The address of the page. */
    readonly href: string;
    /** The terminal in front. */
    readonly terminal: TerminalReference | undefined;
    readonly mark: ComputerInboxes["mark"];
    readonly openCard: ReturnType<typeof useShellLocalTasks>["openCard"];
    readonly openApproval: (thing: ApprovalThing | undefined) => void;
    /** The list that has the requests of Workspaces. */
    readonly requests: {
      /** It is in view, also beside the page. */
      readonly shown: boolean;
      readonly inFront: boolean;
      /** The page of Workspaces, where that list is. */
      readonly open: () => void;
      /** Unfolds the list beside the page. */
      readonly unfold: () => void;
    };
  },
): void {
  const navigate = useNavigate();
  /** What was opened last, and the page it was asked for on. */
  const last = useRef<{ readonly thing: WaitingThing; readonly href: string }>(undefined);
  /** The request that has the focus once its row is in view. */
  const [sought, setSought] = useState<string>();
  const { shown, inFront: listInFront } = requests;
  const unfold = useEffectEvent(requests.unfold);
  useEffect(() => {
    if (!sought || !listInFront) return;
    if (!shown) {
      unfold();
      return;
    }
    document.getElementById(workspaceInboxItemElementId(sought))?.focus();
    // oxlint-disable-next-line react-hooks-js/set-state-in-effect -- the focus was given, which only the page knows
    setSought(undefined);
  }, [sought, shown, listInFront]);

  /** A person who went to a waiting terminal by themselves goes on from there. */
  function inFront(): WaitingThing | undefined {
    return things.find(
      (thing) =>
        thing.kind === "agent" &&
        terminal !== undefined &&
        thing.entry.reference.environmentId === terminal.environmentId &&
        thing.entry.reference.coreId === terminal.coreId &&
        thing.entry.reference.terminalId === terminal.terminalId,
    );
  }

  function open(thing: WaitingThing) {
    const place = answerPlace(thing);
    // A card that lies over the page would hide what comes next.
    openCard(place === "card" && "ask" in thing ? cardOf(thing.ask) : undefined);
    openApproval(thing.kind === "device" || thing.kind === "operation" ? thing : undefined);
    switch (thing.kind) {
      case "agent":
        if (!thing.entry.mark.read) mark(thing.entry, "read");
        void navigate(terminalRouteLink(thing.entry.reference));
        return;
      case "device":
      case "operation":
        return;
      case "mention": {
        const { workspace, taskKey, commentId } = thing.mention;
        void navigate(taskLink(workspace.id, taskKey, commentId));
        return;
      }
      case "workspace_request":
        if (!listInFront) requests.open();
        setSought(thing.item.id);
        return;
      case "bot_question":
      case "bot_review":
        if (place !== "card") void navigate(conversationLink(thing.ask));
    }
  }

  useShortcut(
    "next-attention",
    () => {
      const from =
        last.current?.href === href ? last.current.thing : (inFront() ?? last.current?.thing);
      const next = nextWaiting(things, from);
      if (!next) return;
      last.current = { thing: next, href };
      open(next);
    },
    { available: things.length > 0, unavailableReason: "Nothing needs you" },
  );
}
