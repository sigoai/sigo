import { botsProblem, isModelNotReady } from "@sigo/bots/client";
import type { BotSummary, FirstBot } from "@sigo/bots/contract";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { BotAvatar, MessageComposer, toast } from "../../ui/index.ts";
import { AddProviderDialog } from "./add-provider/index.ts";
import { BotChatFailed, BotChatLoading, type BotChatFailure } from "./bot-chat-gate.tsx";
import { useBotDraft } from "./bot-draft-storage.ts";
import { BotFirstPage } from "./bot-first-message.tsx";
import { BotModelFix } from "./bot-model-fix-card.tsx";
import { BotPageLayout } from "./bot-page-layout.tsx";
import { useAccountBots, useBotComputer, useFirstBotMessage } from "./bots-api.ts";
import { useModelAccessOverview } from "./model-access-api.ts";
import { useDiscoveryRefreshOnFocus } from "./use-discovery-refresh.ts";

/** The place of its unsent words in the drafts, where a Bot has its ID. */
const FIRST_BOT_DRAFT = "first";

interface FirstBotPageProps {
  readonly environmentId: string;
  /** The computer has a Bot, made here or on another device: its page takes over. */
  readonly onBot: (bot: BotSummary) => void;
}

/**
 * The Bot of a computer that has none (DeskBotNew board `state=first|firstNoModel`, ADR-0118). It is there without
 * being made; the first message makes it. Showing this page asks the computer for nothing but its list of Bots, so
 * that it starts no Bot work.
 */
export function FirstBotPage({ environmentId, onBot }: FirstBotPageProps) {
  const { cloudEnv } = useBotComputer(environmentId);
  const { bots, firstBots, presenceByEnv, unavailable, status, retry } = useAccountBots([
    environmentId,
  ]);
  const announced = firstBots.get(environmentId);
  // While its message is on the way the Bot is made, and nothing announces it any more.
  const [bot, setBot] = useState(announced);
  if (announced && announced !== bot) setBot(announced);

  const message = useFirstBotMessage(environmentId);
  const [draft, setDraft] = useBotDraft(environmentId, FIRST_BOT_DRAFT);
  // The one that a first message from this device would reach.
  const made = bots.toSorted((a, b) => a.createdAt - b.createdAt)[0];
  const [, setMadeDraft] = useBotDraft(environmentId, made?.id ?? FIRST_BOT_DRAFT);
  const handOver = useEffectEvent(() => {
    if (!made) return;
    if (draft) {
      setMadeDraft(draft);
      setDraft("");
    }
    onBot(made);
  });
  const madeId = message.isPending ? undefined : made?.id;
  useEffect(() => {
    if (madeId) handOver();
  }, [madeId]);

  const presence = presenceByEnv.get(environmentId);
  const computerName = presence?.computerName ?? cloudEnv?.name ?? "This computer";
  const problem = unavailable[0];
  if (!bot) {
    const waiting = made !== undefined || (status === "loading" && !problem);
    return (
      <EmptyLayout label={waiting ? "Loading Bots" : "Bots unavailable"}>
        {waiting ? (
          <BotChatLoading />
        ) : (
          <BotChatFailed
            failure={whyNoBot(computerName, problem?.problem, presence?.offline)}
            onRetry={problem?.retry ?? retry}
          />
        )}
      </EmptyLayout>
    );
  }

  return (
    <FirstBotChat
      environmentId={environmentId}
      bot={bot}
      runtime={cloudEnv ? "cloud" : "local"}
      computerName={computerName}
      offline={Boolean(presence?.offline)}
      sending={message.isPending}
      draft={draft}
      onDraftChange={setDraft}
      onSend={(text, giveBack) =>
        // Not a callback of `mutate`: those are dropped when the page is left before the answer.
        void message.mutateAsync(text).catch((error: unknown) => {
          giveBack();
          // The card at the bottom shows what is missing, from the readiness that the refusal streams.
          if (!isModelNotReady(error)) toast.error(whyNotSent(error, computerName));
        })
      }
    />
  );
}

function whyNoBot(
  computerName: string,
  problem: ReturnType<typeof botsProblem>,
  offline: boolean | undefined,
): BotChatFailure {
  if (problem === "needsFix")
    return {
      title: "Bots unavailable",
      description: `Run sigo doctor on ${computerName} to fix it.`,
      retryable: true,
    };
  if (offline)
    return { title: `${computerName} is offline`, description: "Its Bots show once it is back." };
  // A computer that answers without announcing a Bot has a version from before there was one.
  if (problem === undefined || problem === "needsUpdate")
    return {
      title: "Bots unavailable",
      description: `Update Sigo on ${computerName} to use them.`,
      retryable: true,
    };
  return { title: "Bots unavailable", retryable: true };
}

function whyNotSent(error: unknown, computerName: string): string {
  const problem = botsProblem(error);
  if (problem === "needsFix") return `Not sent. Run sigo doctor on ${computerName} to fix it.`;
  if (problem === "needsUpdate") return `Not sent. Update Sigo on ${computerName} first.`;
  if (problem === "failing") return `Not sent. Bots did not start on ${computerName}. Try again.`;
  return `Not sent. ${computerName} did not answer. Try again.`;
}

function FirstBotChat({
  environmentId,
  bot,
  runtime,
  computerName,
  offline,
  sending,
  draft,
  onDraftChange,
  onSend,
}: {
  readonly environmentId: string;
  readonly bot: FirstBot;
  readonly runtime: "local" | "cloud";
  readonly computerName: string;
  readonly offline: boolean;
  readonly sending: boolean;
  readonly draft: string;
  readonly onDraftChange: (draft: string) => void;
  /** `giveBack` returns the words to the field when they did not arrive. */
  readonly onSend: (text: string, giveBack: () => void) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [choosing, setChoosing] = useState(false);
  const overview = useModelAccessOverview(environmentId, undefined, choosing);
  const missing =
    bot.modelReadiness && bot.modelReadiness.state !== "ready" ? bot.modelReadiness : undefined;
  // An agent signed in elsewhere is found on the way back. A computer that is ready is left alone.
  useDiscoveryRefreshOnFocus(environmentId, missing !== undefined && !offline);

  async function chooseModel() {
    const { data } = await overview.refetch();
    if (data) setChoosing(true);
    else toast.error(`${computerName} did not answer. Try again.`);
  }

  return (
    <EmptyLayout
      label={`${bot.name} session`}
      title={
        <>
          <BotAvatar
            seed={bot.avatar.seed}
            tone={bot.avatar.tone}
            size="xs"
            className="size-4.5"
            muted={offline}
          />
          <h1 className="m-0 truncate text-body font-semibold text-fg">{bot.name}</h1>
          <span data-slot="bot-place" className="truncate text-body text-fg-subtle">
            {offline ? `${computerName} · offline` : computerName}
          </span>
        </>
      }
    >
      {sending ? (
        <BotChatLoading />
      ) : (
        <BotFirstPage
          bot={bot}
          onPick={(idea) => {
            if (draft.trim() === "") onDraftChange(idea);
            field.current?.focus();
          }}
        />
      )}
      <div className="mx-auto box-border flex min-h-0 w-full max-w-180 flex-none flex-col gap-2 px-5 pt-1 pb-5">
        <MessageComposer
          inputRef={field}
          name={bot.name}
          top={
            missing && (
              <BotModelFix
                environmentId={environmentId}
                botId={undefined}
                botName={bot.name}
                runtime={runtime}
                readiness={missing}
                onOpenModelSettings={() => void chooseModel()}
                onReplaceKey={() => void chooseModel()}
              />
            )
          }
          // What was written stays while it cannot be sent.
          sendDisabled={missing !== undefined || offline || sending}
          value={draft}
          onValueChange={onDraftChange}
          onSend={(text) =>
            onSend(text, () => {
              if (!field.current?.value.trim()) onDraftChange(text);
            })
          }
        />
      </div>
      {choosing && overview.data && (
        <AddProviderDialog
          open
          onOpenChange={setChoosing}
          environmentId={environmentId}
          computerName={computerName}
          botName={bot.name}
          customEndpoints={false}
          codingPlans={overview.data.codingPlans}
          credentials={overview.data.credentials}
        />
      )}
    </EmptyLayout>
  );
}

/** The page of a Bot without the pages beside it: there are no Tasks and Settings yet. */
function EmptyLayout({
  label,
  title = null,
  children,
}: {
  readonly label: string;
  readonly title?: React.ReactNode;
  readonly children: React.ReactNode;
}) {
  return (
    <BotPageLayout
      label={label}
      title={title}
      open={false}
      tab="tasks"
      onOpenChange={() => undefined}
      onOpenTab={() => undefined}
      home={undefined}
      homeLabel="Bot home"
      panelHost={undefined}
    >
      {children}
    </BotPageLayout>
  );
}
