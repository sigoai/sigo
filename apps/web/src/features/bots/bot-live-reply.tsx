import { botTurnConversation, type BotConversationStore } from "@sigo/bots/client";
import { useShallow, useStore } from "@sigo/state/react";
import { createStreamingTextSmoother } from "@sigo/streaming-render";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { ReplyMarkdown } from "../../ui/code/reply-markdown.tsx";
import { createFreshWords } from "../../ui/lib/fresh-words.ts";
import {
  DESKTOP_SURFACE_VISIBILITY_EVENT,
  isDesktopSurfaceVisible,
} from "../desktop-host/surface-visibility.ts";

function subscribeToPacedText(
  conversation: BotConversationStore,
  turnId: string,
  partId: string,
  onText: (text: string, completed: boolean) => void,
  /** How many code units at the end are not in full color yet. */
  onFresh: (count: number) => void,
) {
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let smoother = createStreamingTextSmoother();
  let source = "";
  let frame = 0;
  let completed = false;
  let lastMode: "hidden" | "reduced-motion" | "live" | undefined;
  const readBaseline = () => conversation.store.getState().replyBaselines.get(turnId)?.get(partId);
  let baseline: ReturnType<typeof readBaseline>;

  function reveal() {
    const now = performance.now();
    const { text, pending } = smoother.read(now);
    const fresh = smoother.fresh(now);
    onText(text, completed);
    onFresh(fresh);
    frame = pending || fresh > 0 ? requestAnimationFrame(reveal) : 0;
  }

  function sync() {
    const { live, online } = conversation.store.getState();
    const turn = botTurnConversation(live, turnId)?.activeTurn;
    const part = turn?.parts.find(({ id }) => id === partId);
    if (!online || !part || part.kind !== "text") return;
    const nextBaseline = readBaseline();
    const mode = !isDesktopSurfaceVisible() ? "hidden" : motion.matches ? "reduced-motion" : "live";
    if (baseline === nextBaseline && part.text === source && mode === lastMode) return;
    lastMode = mode;
    const now = performance.now();
    if (baseline !== nextBaseline || !part.text.startsWith(source)) {
      const replay = nextBaseline?.text ?? part.text;
      source = part.text.startsWith(replay) ? replay : part.text;
      baseline = nextBaseline;
      completed = nextBaseline?.completed ?? false;
      smoother = createStreamingTextSmoother();
      smoother.setMode("replay");
      smoother.append(source, now);
      if (completed) smoother.finish();
    }
    smoother.setMode(mode);
    if (part.text !== source) smoother.append(part.text.slice(source.length), now);
    source = part.text;
    cancelAnimationFrame(frame);
    reveal();
  }

  const unsubscribe = conversation.store.subscribe(sync);
  motion.addEventListener("change", sync);
  document.addEventListener("visibilitychange", sync);
  document.addEventListener(DESKTOP_SURFACE_VISIBILITY_EVENT, sync);
  sync();
  return () => {
    unsubscribe();
    motion.removeEventListener("change", sync);
    document.removeEventListener("visibilitychange", sync);
    document.removeEventListener(DESKTOP_SURFACE_VISIBILITY_EVENT, sync);
    cancelAnimationFrame(frame);
  };
}

interface LiveReplyProps {
  readonly conversation: BotConversationStore;
  readonly turnId: string;
}

function LiveTextPart({ conversation, turnId, partId }: LiveReplyProps & { partId: string }) {
  const replay = useStore(conversation.store, ({ replyBaselines }) =>
    replyBaselines.get(turnId)?.get(partId),
  );
  const [visible, setVisible] = useState(replay?.text ?? "");
  const [completed, setCompleted] = useState(replay?.completed ?? false);
  const [fresh, setFresh] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const [words] = useState(createFreshWords);

  useEffect(
    () =>
      subscribeToPacedText(
        conversation,
        turnId,
        partId,
        (text, settled) => {
          setVisible(text);
          setCompleted(settled);
        },
        setFresh,
      ),
    [conversation, turnId, partId],
  );
  // Once the words are in the page, and before they are painted.
  useLayoutEffect(() => words.show(root.current, fresh), [words, visible, fresh]);
  useLayoutEffect(() => () => words.show(null, 0), [words]);

  return visible ? (
    <div ref={root}>
      <ReplyMarkdown text={visible} live={!completed} />
    </div>
  ) : null;
}

export function BotLiveReply({ conversation, turnId }: LiveReplyProps) {
  const partIds = useStore(
    conversation.store,
    useShallow(({ live, online }) => {
      const turn = online ? botTurnConversation(live, turnId)?.activeTurn : undefined;
      return turn ? turn.parts.flatMap((part) => (part.kind === "text" ? [part.id] : [])) : [];
    }),
  );
  if (partIds.length === 0) return null;
  return (
    <div data-slot="bot-streaming-reply" className="flex min-w-0 flex-col gap-2.5 empty:hidden">
      {partIds.map((id) => (
        <LiveTextPart key={id} conversation={conversation} turnId={turnId} partId={id} />
      ))}
    </div>
  );
}

/** Says each reply of the conversation on the page once it is whole. */
export function BotReplyAnnouncement({
  conversation,
  conversationId,
  botName,
}: {
  readonly conversation: BotConversationStore;
  /** The conversation that is on the page; none is the Main conversation. */
  readonly conversationId?: string | undefined;
  readonly botName: string;
}) {
  const completed = useStore(conversation.store, ({ live, completedReplies }) => {
    const shown = conversationId ?? live.bot?.ownerConversationId;
    return shown === undefined ? undefined : completedReplies[shown];
  });
  return (
    <div role="status" aria-atomic="true" className="sr-only">
      {completed && <span key={completed.id}>{botName} replied.</span>}
    </div>
  );
}
