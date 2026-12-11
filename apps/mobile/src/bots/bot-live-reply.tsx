import type { BotConversationStore } from "@sigo/bots/client";
import type { ActiveBotTurn } from "@sigo/bots/contract";
import { useStore } from "@sigo/state/react";
import { createStreamingTextSmoother } from "@sigo/streaming-render";
import { memo, useEffect, useRef, useState } from "react";
import { AppState, View } from "react-native";
import { useReducedMotion } from "react-native-reanimated";

import { BotMarkdown } from "../ui/patterns/chat-thread/ChatMarkdown.tsx";

export function BotLiveReply({
  turnId,
  conversation,
  active,
}: {
  readonly turnId: string;
  readonly conversation: BotConversationStore;
  readonly active: boolean;
}) {
  const turn = useStore(conversation.store, ({ live }) => live.activeTurn);
  // The store replaces the page map whenever an authoritative stream snapshot arrives.
  const snapshot = useStore(conversation.store, ({ pages }) => pages);
  if (turn?.turnId !== turnId) return null;
  return <LiveReplyParts turn={turn} active={active} snapshot={snapshot} />;
}

function LiveReplyParts({
  turn,
  active,
  snapshot,
}: {
  readonly turn: ActiveBotTurn;
  readonly active: boolean;
  readonly snapshot: object;
}) {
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

  const hasText = turn.parts.some((part) => part.kind === "text" && part.text.length > 0);
  return (
    <View testID="bot-chat-streaming" {...(hasText && { className: "gap-3" })}>
      {turn.parts.map(
        (part) =>
          part.kind === "text" && (
            <LiveTextPart
              key={part.id}
              text={part.text}
              snapshot={snapshot}
              immediate={!active || !foreground || reducedMotion}
            />
          ),
      )}
    </View>
  );
}

// A delta changes only its own text part, even if the turn contains other parts.
const LiveTextPart = memo(function LiveTextPart({
  text,
  snapshot,
  immediate,
}: {
  readonly text: string;
  readonly snapshot: object;
  readonly immediate: boolean;
}) {
  const [visible, setVisible] = useState({ text, snapshot });
  const cursor = useRef<
    | {
        text: string;
        snapshot: object;
        smoother: ReturnType<typeof createStreamingTextSmoother>;
      }
    | undefined
  >(undefined);

  useEffect(() => {
    const now = performance.now();
    let current = cursor.current;
    if (current?.snapshot !== snapshot || !text.startsWith(current.text)) {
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
      setVisible((previous) =>
        previous.text === next.text && previous.snapshot === snapshot
          ? previous
          : { text: next.text, snapshot },
      );
      if (next.pending) frame = requestAnimationFrame(reveal);
    }
    reveal(now);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [text, snapshot, immediate]);

  const rendered =
    immediate || visible.snapshot !== snapshot || !text.startsWith(visible.text)
      ? text
      : visible.text;
  return rendered ? <BotMarkdown text={rendered} streaming /> : null;
});
