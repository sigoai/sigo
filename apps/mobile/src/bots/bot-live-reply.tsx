import { botTurnConversation, type BotConversationStore } from "@sigo/bots/client";
import { useShallow, useStore } from "@sigo/state/react";
import { createStreamingTextSmoother } from "@sigo/streaming-render";
import { useEffect, useRef, useState } from "react";
import { AppState, View } from "react-native";
import { useReducedMotion } from "react-native-reanimated";

import { BotReplyBubble } from "./bot-reply-bubble.tsx";

interface LiveReplyProps {
  readonly turnId: string;
  readonly conversation: BotConversationStore;
  readonly active: boolean;
}

export function BotLiveReply({ turnId, conversation, active }: LiveReplyProps) {
  const partIds = useStore(
    conversation.store,
    useShallow(({ live }) => {
      const turn = botTurnConversation(live, turnId)?.activeTurn;
      return turn ? turn.parts.flatMap((part) => (part.kind === "text" ? [part.id] : [])) : [];
    }),
  );
  const reducedMotion = useReducedMotion();
  const [foreground, setForeground] = useState(
    () => AppState.currentState !== "background" && AppState.currentState !== "inactive",
  );
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) =>
      setForeground(state === "active"),
    );
    return () => subscription.remove();
  }, []);

  if (partIds.length === 0) return null;
  return (
    <View testID="bot-chat-streaming" className="gap-[8px]">
      {partIds.map((id) => (
        <LiveTextPart
          key={id}
          conversation={conversation}
          turnId={turnId}
          active={active && foreground && !reducedMotion}
          partId={id}
        />
      ))}
    </View>
  );
}

function LiveTextPart({
  conversation,
  turnId,
  partId,
  active,
}: LiveReplyProps & { readonly partId: string }) {
  const text = useStore(conversation.store, ({ live }) => {
    const part = botTurnConversation(live, turnId)?.activeTurn?.parts.find(
      ({ id }) => id === partId,
    );
    return part?.kind === "text" ? part.text : "";
  });
  const snapshot = useStore(conversation.store, ({ replyBaselines }) =>
    replyBaselines.get(turnId)?.get(partId),
  );
  const immediate = !active || snapshot?.completed === true;
  const [visible, setVisible] = useState({ text, snapshot, fresh: 0 });
  const cursor = useRef<
    | {
        text: string;
        snapshot: typeof snapshot;
        smoother: ReturnType<typeof createStreamingTextSmoother>;
      }
    | undefined
  >(undefined);

  useEffect(() => {
    const now = performance.now();
    let current = cursor.current;
    if (!current || current.snapshot !== snapshot || !text.startsWith(current.text)) {
      const smoother = createStreamingTextSmoother();
      smoother.setMode("replay");
      smoother.append(text, now);
      current = { text, snapshot, smoother };
      cursor.current = current;
    } else {
      current.smoother.setMode(immediate ? "replay" : "live");
      current.smoother.append(text.slice(current.text.length), now);
      current.text = text;
    }
    const { smoother } = current;
    let frame: number | undefined;
    function reveal(at: number) {
      const next = smoother.read(at);
      const fresh = smoother.fresh(at);
      setVisible((previous) =>
        previous.text === next.text && previous.snapshot === snapshot && previous.fresh === fresh
          ? previous
          : { text: next.text, snapshot, fresh },
      );
      if (next.pending || fresh > 0) frame = requestAnimationFrame(reveal);
    }
    reveal(now);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [text, snapshot, immediate]);

  const whole = immediate || visible.snapshot !== snapshot || !text.startsWith(visible.text);
  const rendered = whole ? text : visible.text;
  return rendered ? (
    <BotReplyBubble
      text={rendered}
      streaming={!snapshot?.completed}
      fresh={whole ? 0 : visible.fresh}
    />
  ) : null;
}
