import { botTurnConversation, type BotConversationStore } from "@sigo/bots/client";
import { useShallow, useStore } from "@sigo/state/react";
import { createStreamingTextSmoother } from "@sigo/streaming-render";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";

import { motionDurations, motionEasings } from "../ui/foundation/motionTokens.ts";
import { BotReplyBubble } from "./bot-reply-bubble.tsx";
import { useForeground } from "./use-foreground.ts";

const SMALL = { opacity: 0, transform: [{ scale: 0.86 }] };
const WHOLE = { opacity: 1, transform: [{ scale: 1 }] };
/** The first words come out of the place of the line that said what the Bot does (decision 0279). */
const GROWS = {
  transformOrigin: "left bottom",
  animationName: { from: SMALL, to: WHOLE },
  animationDuration: motionDurations.bubbleGrow,
  animationTimingFunction: motionEasings.settle,
} as const;
/** With reduced motion it only fades in. */
const FADES = {
  ...GROWS,
  animationName: { from: { opacity: SMALL.opacity }, to: { opacity: WHOLE.opacity } },
} as const;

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
  const foreground = useForeground();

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
  const still = useReducedMotion();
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
    <Animated.View style={still ? FADES : GROWS}>
      <BotReplyBubble
        text={rendered}
        streaming={!snapshot?.completed}
        fresh={whole ? 0 : visible.fresh}
      />
    </Animated.View>
  ) : null;
}
