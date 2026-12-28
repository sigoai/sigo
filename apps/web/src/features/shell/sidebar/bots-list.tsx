import type { BotSummary, FirstBot } from "@sigo/bots/contract";
import type {
  AccountLocalTask,
  AccountOwnerAsk,
  BotListStatus,
  BotWork,
} from "@sigo/bots/headless";
import { Eye, Plus } from "lucide-react";
import { useId } from "react";

import { Button, ContextMenuItem, RailScrollArea, Skeleton } from "../../../ui/index.ts";
import { useNow } from "../../../ui/lib/clock.tsx";
import { botRowState } from "../../bots/bot-row-state.ts";
import type { EnvironmentBotPresenceMeta, UnavailableBots } from "../../bots/bots-api.ts";
import { useHiddenBots } from "../../bots/hidden-bots.ts";
import { BotRow, FirstBotRow, OwnTaskRow } from "./bot-row.tsx";
import { AddButton, ListHead, ListSays } from "./list-head.tsx";

/** What the account has of Bots. */
export interface AccountBotList {
  readonly bots: readonly BotSummary[];
  /** Shown while there is no Bot. */
  readonly firstBot?: { readonly environmentId: string; readonly bot: FirstBot } | undefined;
  readonly asks: readonly AccountOwnerAsk[];
  readonly work: readonly BotWork[];
  /** Tasks that wait for the person and have no Bot. */
  readonly ownTasks: readonly AccountLocalTask[];
  readonly presenceByEnv: ReadonlyMap<string, EnvironmentBotPresenceMeta>;
  /** Computers that are online while their Bots are not. */
  readonly unavailable: readonly UnavailableBots[];
  /** What an empty list means. Bots that are known show in every status. */
  readonly status: BotListStatus;
  readonly retry: () => void;
  /** Undefined while no computer can make a Bot. */
  readonly onNewBot: (() => void) | undefined;
  readonly onDelete: (bot: BotSummary) => void;
}

/** The step outside this browser, when trying again cannot help before it is done. */
function firstStep({ problem, computerName }: UnavailableBots): string | undefined {
  if (problem === "needsFix") return `Run sigo doctor on ${computerName} to fix it.`;
  if (problem === "needsUpdate") return `Update Sigo on ${computerName} to use them.`;
  return undefined;
}

function BotsUnavailable({ bots }: { readonly bots: UnavailableBots }) {
  const note = firstStep(bots);
  return (
    <div role="status" title={bots.computerName} className="flex flex-col py-0.5 pr-1 pb-1 pl-2.25">
      <div className="flex min-h-7 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-body text-fg-muted">Bots unavailable</span>
        <Button size="small" onClick={bots.retry}>
          Try again
        </Button>
      </div>
      {note && <p className="m-0 text-label text-pretty text-fg-muted">{note}</p>}
    </div>
  );
}

/** What is said in place of rows. */
function NoBots({
  list,
  hidden,
  onShow,
}: {
  list: AccountBotList;
  hidden: boolean;
  onShow: () => void;
}) {
  if (hidden)
    return (
      <div className="px-2.25 py-1">
        <Button size="small" variant="secondary" onClick={onShow}>
          Show hidden Bots
        </Button>
      </div>
    );
  if (list.status === "loading")
    return (
      <div
        role="status"
        aria-label="Loading Bots"
        className="flex h-12 items-center gap-2.5 pl-2.25"
      >
        <Skeleton className="size-6 flex-none rounded-capsule" />
        <Skeleton className="h-3 w-24" />
      </div>
    );
  if (list.status === "failed")
    return (
      <div role="status" className="flex items-center gap-2 px-2.25 py-1 text-label text-fg-subtle">
        <span className="min-w-0 flex-1">Could not load your Bots</span>
        <Button variant="secondary" size="small" onClick={list.retry}>
          Try again
        </Button>
      </div>
    );
  if (list.status === "locked") return <ListSays>Open a computer to see its Bots</ListSays>;
  if (list.unavailable.length > 0) return null;
  return <ListSays>They work while you are away.</ListSays>;
}

/** The Bots of every computer (DeskNavigation `place=bots`, decision 0227). */
export function BotsList({
  list,
  selected,
  onOpenTask,
}: {
  list: AccountBotList;
  /** The one in front. */
  selected: { readonly environmentId: string; readonly botId: string } | undefined;
  onOpenTask: (task: AccountLocalTask) => void;
}) {
  const head = useId();
  const now = useNow();
  const { isHidden, hide, showAll } = useHiddenBots();
  const { bots, firstBot, asks, work, ownTasks, presenceByEnv, unavailable, onNewBot } = list;
  const rows = bots.map((bot) => {
    const ofBot = ({ botId, environmentId }: { botId: string; environmentId: string }) =>
      botId === bot.id && environmentId === bot.environmentId;
    const presence = presenceByEnv.get(bot.environmentId);
    return {
      bot,
      presence,
      state: botRowState({ bot, presence, asks: asks.filter(ofBot), work: work.find(ofBot) }),
      selected: selected !== undefined && ofBot(selected),
    };
  });
  // The number on the icon always leads to a row, so one that needs the person is never out of the list.
  const shown = rows.filter(
    ({ bot, state, selected: open }) => !isHidden(bot) || state.status === "attention" || open,
  );
  const anyHidden = bots.some(isHidden);
  return (
    <section
      aria-labelledby={head}
      data-slot="bots-list"
      className="flex min-h-0 flex-1 flex-col px-2.5 pb-2.5"
    >
      <ListHead
        id={head}
        title="Bots"
        action={onNewBot && <AddButton label="New Bot" onAdd={onNewBot} />}
        menu={
          <>
            <ContextMenuItem disabled={!onNewBot} onSelect={() => onNewBot?.()}>
              <Plus aria-hidden="true" />
              New Bot
            </ContextMenuItem>
            <ContextMenuItem disabled={!anyHidden} onSelect={showAll}>
              <Eye aria-hidden="true" />
              Show hidden Bots
            </ContextMenuItem>
          </>
        }
      />
      <RailScrollArea className="-mr-2.5" contentClassName="flex flex-col gap-px">
        {unavailable.map((item) => (
          <BotsUnavailable key={item.environmentId} bots={item} />
        ))}
        {ownTasks.map((task) => (
          <OwnTaskRow
            key={`${task.environmentId}:${task.taskId}`}
            task={task}
            now={now}
            onOpen={() => onOpenTask(task)}
          />
        ))}
        {shown.map(({ bot, presence, state, selected: open }) => (
          <BotRow
            key={`${bot.environmentId}:${bot.id}`}
            bot={bot}
            state={state}
            selected={open}
            now={now}
            onHide={() => hide(bot)}
            onDelete={presence?.offline ? undefined : () => list.onDelete(bot)}
          />
        ))}
        {shown.length === 0 &&
          (bots.length === 0 && firstBot && list.status === "ready" ? (
            <FirstBotRow
              {...firstBot}
              selected={selected?.environmentId === firstBot.environmentId}
            />
          ) : (
            <NoBots list={list} hidden={anyHidden} onShow={showAll} />
          ))}
      </RailScrollArea>
    </section>
  );
}
