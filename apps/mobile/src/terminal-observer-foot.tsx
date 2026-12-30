// The one thing over the end of a terminal, above its keys (IOSTerminal): what is wrong with the connection, a computer
// that takes long to answer, someone who types elsewhere, or what the agent asks.
import type { ReactNode } from "react";
import { View } from "react-native";

import { useNow } from "./inbox/use-now.ts";
import { TerminalConnectionBanner } from "./terminal-connection-banner.tsx";
import type { ObserverControls } from "./terminal-observer-controls.tsx";
import type { TerminalObserverProps } from "./terminal-observer-props.ts";
import type { ObserverSession } from "./terminal-observer-session.ts";
import { TerminalOtherInput } from "./terminal-other-input.tsx";
import { READING_COLUMN, TerminalNote } from "./ui/index.ts";
import { useAfter } from "./ui/patterns/chat-thread/useAfter.ts";

const SLOW_AFTER_MS = 10_000;

export function TerminalFoot({
  session,
  controls,
  props,
}: {
  session: ObserverSession;
  controls: ObserverControls;
  props: TerminalObserverProps;
}) {
  const { status, connectionIssue, connectionNotice, lastFrameAt, inputSurface } = session;
  const { bannerVisible, showCenteredLoading, messageBoxVisible, arrowsAt } = controls;
  const { tablet = false, computer, onHome, onSpaces, ask } = props;
  const now = useNow();
  const slow = useAfter(SLOW_AFTER_MS, showCenteredLoading ? "opening" : undefined);
  const typing = session.lost ?? session.otherInput;
  if (bannerVisible)
    return (
      <Note>
        <TerminalConnectionBanner
          issue={
            connectionIssue ?? {
              kind: status === "failed" || status === "unavailable" ? status : "disconnected",
            }
          }
          lastFrameAt={lastFrameAt}
          reconnecting={connectionNotice === "reconnecting"}
          retryExhausted={session.retryExhausted}
          reach={props.reach}
          computer={computer}
          agent={props.agent}
          now={now}
          onRetry={props.onRetry}
          onSpaces={
            tablet
              ? undefined
              : onSpaces &&
                (() => {
                  session.clipboard.current?.cancel();
                  onSpaces();
                })
          }
        />
      </Note>
    );
  if (slow)
    return (
      <Note>
        <TerminalNote
          busy
          testID="terminal-slow"
          title={`Still waiting for ${computer ?? "the computer"}`}
          text="It may be asleep or have a weak connection. The terminal opens as soon as it replies."
          action={!tablet && onHome ? { label: "Back to Terminals", onPress: onHome } : undefined}
        />
      </Note>
    );
  if (typing && !session.failed)
    return (
      <Note>
        <TerminalOtherInput
          holder={typing.holder}
          computer={computer}
          onFit={() => void session.claimSize()}
        />
      </Note>
    );
  const busy =
    showCenteredLoading ||
    messageBoxVisible ||
    inputSurface.keyboardUp ||
    session.scrollHistory ||
    session.scrolledUp ||
    arrowsAt !== undefined;
  return busy ? null : ask;
}

function Note({ children }: { readonly children: ReactNode }) {
  return <View className={`${READING_COLUMN} px-[16px] pt-[8px]`}>{children}</View>;
}
