// Four-state status badge: status dot + status label. Values match web (Needs you / In progress / Done / Idle);
// colors come from dedicated design-tokens status-* slots, with platform differences handled in token mode rather than here.
import { useEffect, useRef, useState } from "react";
import { AppState, Text, View } from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";

import type { ThemeColorKey } from "../../../platform/theme/palette.ts";
import { statusPings } from "./status-pings.ts";

/** Status for the four Inbox groups; matches `@sigo/terminals` `InboxGroup`, kept decoupled from domain packages. */
export type Status = "attention" | "active" | "done" | "idle";

const STATUS_TOKEN = {
  attention: { color: "statusAttention", bg: "bg-status-attention", text: "text-status-attention" },
  active: { color: "statusActive", bg: "bg-status-active", text: "text-status-active" },
  done: { color: "statusDone", bg: "bg-status-done", text: "text-status-done" },
  idle: { color: "statusIdle", bg: "bg-status-idle", text: "text-status-idle" },
} as const satisfies Record<
  Status,
  { readonly color: ThemeColorKey; readonly bg: string; readonly text: string }
>;

/** Canonical agent status labels (shared by group headers and screen readers). */
export const STATUS_LABEL: Record<Status, string> = {
  attention: "Needs you",
  active: "In progress",
  done: "Done",
  idle: "Idle",
};

/** Palette key for the status color: use `colors[statusColor(s)]` when imperative color access (SVG, native controls) is needed. */
export function statusColor(status: Status): ThemeColorKey {
  return STATUS_TOKEN[status].color;
}

/** `lg` is the dot of `StateMark`, for a row that shows both. */
const DOT_SIZE = { sm: "h-[4px] w-[4px]", md: "h-[6px] w-[6px]", lg: "h-[8px] w-[8px]" } as const;

/**
 * Ping matching web `animate-status-ping`: 1.25s, concentric scale 1 -> 2.6 while fading 0.85 -> 0, curve cubic-bezier(0, 0, 0.2, 1).
 * ADR-0049: plays 3 pulses when the dot enters In progress, then rests on the static solid dot so the UI thread goes idle. A keyed dot
 * (`pingKey`) remounting with an unchanged In progress status does not play again.
 */
const PING_DURATION = 1250;
const PING_PULSES = 3;
const PING_EASING = Easing.bezier(0, 0, 0.2, 1);

/** Ring that pings outward behind the solid dot; only used for the `active` (In progress) status. */
function PingRing({
  bgClass,
  size,
  pingKey,
}: {
  bgClass: string;
  size: keyof typeof DOT_SIZE;
  pingKey: string | undefined;
}) {
  const progress = useSharedValue(1);
  const reduceMotion = useReducedMotion();
  // Decided once per mount, before the dot reports In progress as seen: a dot that already showed In progress counts as played.
  const [ping] = useState(() => pingKey === undefined || statusPings.shouldPing(pingKey));
  const played = useRef(!ping);

  useEffect(() => {
    function settle() {
      // Stop with the ring invisible, leaving the solid dot.
      cancelAnimation(progress);
      progress.value = 1;
    }
    function play() {
      if (played.current) return;
      played.current = true;
      progress.value = 0;
      progress.value = withRepeat(
        withTiming(1, { duration: PING_DURATION, easing: PING_EASING }),
        PING_PULSES,
        false,
      );
    }
    if (reduceMotion) {
      settle();
      return;
    }
    if (AppState.currentState === "active") play();
    // Backgrounding settles an in-flight ripple instead of replaying it on return; a dot that
    // mounted in the background plays once the app first becomes active.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") play();
      else settle();
    });
    return () => {
      subscription.remove();
      cancelAnimation(progress);
    };
  }, [progress, reduceMotion]);

  const ringStyle = useAnimatedStyle(() => ({
    opacity: 0.85 * (1 - progress.value),
    transform: [{ scale: 1 + 1.6 * progress.value }],
  }));

  return (
    <Animated.View
      accessible={false}
      className={`absolute rounded-full ${DOT_SIZE[size]} ${bgClass}`}
      style={ringStyle}
    />
  );
}

/** Decorative status dot; Idle renders nothing so only active/attention/done entries draw indicators. */
export function StatusDot({
  status,
  size = "md",
  pingKey,
}: {
  status: Status;
  size?: keyof typeof DOT_SIZE;
  /** Identity of the terminal or agent shown: its In progress ping plays on entering In progress or first appearance, not on remount. */
  pingKey?: string | undefined;
}) {
  useEffect(() => {
    if (pingKey !== undefined) statusPings.seen(pingKey, status);
  }, [pingKey, status]);
  if (status === "idle") return null;
  if (status !== "active")
    return (
      <View
        accessible={false}
        testID={`status-dot-${status}`}
        className={`rounded-full ${DOT_SIZE[size]} ${STATUS_TOKEN[status].bg}`}
      />
    );
  return (
    <View className={`items-center justify-center ${DOT_SIZE[size]}`}>
      <PingRing key={pingKey} bgClass={STATUS_TOKEN[status].bg} size={size} pingKey={pingKey} />
      <View
        accessible={false}
        testID={`status-dot-${status}`}
        className={`rounded-full ${DOT_SIZE[size]} ${STATUS_TOKEN[status].bg}`}
      />
    </View>
  );
}

/** Status label text using the status color. */
export function StatusLabel({ status, className }: { status: Status; className?: string }) {
  return (
    <Text className={`text-label font-medium ${STATUS_TOKEN[status].text} ${className ?? ""}`}>
      {STATUS_LABEL[status]}
    </Text>
  );
}
