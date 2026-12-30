import type { BotConversationStore } from "@sigo/bots/client";
import { changedConversationName, type BotConversationSummary } from "@sigo/bots/contract";
import {
  botConversationChangeProblem,
  useBotConversationChanges,
  type BotActionTarget,
} from "@sigo/bots/headless";
import { useState } from "react";

import { toast } from "../../ui/index.ts";
import type { BotConversationActions, BotConversationNamePlace } from "./bot-conversation-menu.tsx";

/** Says why a name or the archive was not taken. */
const failed = (error: unknown) => toast.error(botConversationChangeProblem(error));

/**
 * What the owner does with the Side conversations of one Bot's page (decision 0238), and what of it is under way: which
 * name is a field, and which conversation the page asks about before it deletes it. Nothing can be changed while the
 * computer is away, so then there is nothing to offer.
 */
export function useBotConversationActions(
  target: BotActionTarget,
  botId: string,
  conversation: BotConversationStore,
  {
    online,
    list,
    working,
  }: {
    readonly online: boolean;
    readonly list: readonly BotConversationSummary[];
    /** The conversations in which the Bot answers now. */
    readonly working: readonly string[];
  },
): {
  readonly actions: BotConversationActions | undefined;
  /** The conversation that this page deleted last: it is gone by the owner's own hand. */
  readonly deleted: string | undefined;
} {
  const { rename, archive, remove } = useBotConversationChanges(target, botId, conversation);
  const [renaming, setRenaming] = useState<{
    readonly id: string;
    readonly at: BotConversationNamePlace;
  }>();
  const [askedId, setAskedId] = useState<string>();
  const [deleted, setDeleted] = useState<string>();
  const sides = list.filter(({ scope }) => scope === "side");
  const asked = sides.find(({ id }) => id === askedId);
  const actions: BotConversationActions = {
    renaming: sides.some(({ id }) => id === renaming?.id) ? renaming : undefined,
    rename: (id, at) => setRenaming({ id, at }),
    named(name) {
      const old = sides.find(({ id }) => id === renaming?.id);
      setRenaming(undefined);
      const title = old && changedConversationName(name, old.title);
      if (!old || title === undefined) return;
      rename.mutate({ conversationId: old.id, title }, { onError: failed });
    },
    archive: (id) => archive.mutate(id, { onError: failed }),
    asked: asked && {
      id: asked.id,
      name: asked.title,
      answering: working.includes(asked.id),
    },
    ask(id) {
      remove.reset();
      setAskedId(id);
    },
    answer(sure) {
      if (!sure || !asked) {
        setAskedId(undefined);
        return;
      }
      setDeleted(asked.id);
      remove.mutate(asked.id, {
        onSuccess: () => setAskedId(undefined),
        onError: () => setDeleted(undefined),
      });
    },
    deleting: remove.isPending,
    problem: remove.isError ? botConversationChangeProblem(remove.error) : undefined,
  };
  return { actions: online ? actions : undefined, deleted };
}
