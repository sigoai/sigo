// What the owner says to a Bot flies from where it was written or pressed to its place in the conversation (decision 0279).
// One bubble is in the air at a time. It is drawn over the whole chat, and the real one is hidden until it has landed.
import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  StyleSheet,
  Text,
  View,
  type FlatList,
  type TextInputInstance,
  type ViewInstance,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

import { motionDurations, motionWorkletEasings } from "../../foundation/motionTokens.ts";
import { useChatLook } from "./useChatLook.ts";

/** From the corner of the message field to the corner of a bubble around the same words. */
const FIELD_TO_BUBBLE = { x: -16, y: -3 };
/** A bubble whose place does not appear by then is not waited for. */
const NO_PLACE_MS = 300;
/** The last frame is drawn before the real bubble takes over. */
const LANDED_MS = motionDurations.bubbleFlight + 32;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The bubble in the conversation. */
interface Place extends Box {
  /** With the Bot, or on its way to it. An outlined one waits (decision 0277). */
  readonly filled: boolean;
}

/** Where a bubble comes from: its own corner, or the finger, which is then in its middle. In the window. */
interface TakeOff {
  readonly x: number;
  readonly y: number;
  readonly of: "corner" | "middle";
}

interface Flight {
  /** The bubble in the conversation that it becomes. */
  readonly id: string;
  readonly text: string;
  readonly from: TakeOff;
  readonly to?: Place;
}

export interface BubbleAir {
  readonly flight: Flight | undefined;
  /** How far its place moved since it took off. */
  readonly moved: SharedValue<number>;
  /** From the words in the message field, before it is emptied. */
  readonly fromField: (
    id: string,
    text: string,
    field: RefObject<TextInputInstance | null>,
  ) => void;
  /** From the finger that pressed an answer. */
  readonly fromTouch: (id: string, text: string) => void;
  readonly onTouch: (at: { readonly x: number; readonly y: number }) => void;
  /** The list has another height: the place moves while the card below the conversation folds. */
  readonly follow: () => void;
  readonly land: (from: TakeOff, to: Place) => void;
  readonly end: () => void;
}

/** The end of this list is where a bubble comes to rest. */
type EndOfList = RefObject<Pick<FlatList, "getNativeScrollRef"> | null>;

/** Without a place to start from, or with reduced motion, a bubble is simply there. */
export function useBubbleAir(list: EndOfList): BubbleAir {
  const still = useReducedMotion();
  const [flight, setFlight] = useState<Flight>();
  const touch = useRef<{ readonly x: number; readonly y: number }>(undefined);
  const moved = useSharedValue(0);
  const listHeight = useRef<number>(undefined);
  /** Measured and not counted from layout events: one of them can be of the layout that the place was measured in. */
  const measureList = () =>
    (list.current?.getNativeScrollRef() as ViewInstance | null)?.getBoundingClientRect().height;

  function start(id: string, text: string, from: TakeOff | undefined) {
    moved.set(0);
    setFlight(from && text !== "" && !still ? { id, text, from } : undefined);
  }

  return {
    flight,
    moved,
    fromField(id, text, field) {
      const box = field.current?.getBoundingClientRect();
      start(
        id,
        text,
        box && { of: "corner", x: box.x + FIELD_TO_BUBBLE.x, y: box.y + FIELD_TO_BUBBLE.y },
      );
    },
    fromTouch(id, text) {
      start(id, text, touch.current && { of: "middle", ...touch.current });
      touch.current = undefined;
    },
    onTouch(at) {
      touch.current = at;
    },
    follow() {
      const height = measureList();
      if (height !== undefined && listHeight.current !== undefined)
        moved.set(height - listHeight.current);
    },
    land(from, to) {
      listHeight.current = measureList();
      setFlight((now) => (now && !now.to ? { ...now, from, to } : now));
    },
    end: () => setFlight(undefined),
  };
}

const InTheAir = createContext<{
  readonly id: string | undefined;
  readonly land: (to: Place) => void;
}>({ id: undefined, land: () => undefined });

/** Around the whole chat: the bubble flies over everything in it. */
export function BubbleSky({
  air: { flight, moved, onTouch, land, end },
  children,
}: {
  readonly air: BubbleAir;
  readonly children: ReactNode;
}) {
  const sky = useRef<ViewInstance>(null);
  const waits = flight !== undefined && flight.to === undefined;
  useEffect(() => {
    if (!waits) return undefined;
    const timer = setTimeout(end, NO_PLACE_MS);
    return () => clearTimeout(timer);
  }, [waits, end]);

  /** Both places are told in the window, and the bubble is drawn in this view. */
  function landInSky(to: Place) {
    const origin = sky.current?.getBoundingClientRect();
    if (!flight || !origin) return end();
    const { from } = flight;
    land(
      { ...from, x: from.x - origin.x, y: from.y - origin.y },
      { ...to, x: to.x - origin.x, y: to.y - origin.y },
    );
  }

  return (
    <InTheAir value={{ id: flight?.id, land: landInSky }}>
      <View
        className="flex-1"
        onTouchStart={({ nativeEvent: { pageX, pageY } }) => onTouch({ x: pageX, y: pageY })}
      >
        {children}
        <View ref={sky} pointerEvents="none" style={StyleSheet.absoluteFill}>
          {flight?.to && (
            <FlyingBubble
              key={flight.id}
              text={flight.text}
              from={flight.from}
              to={flight.to}
              moved={moved}
              onLanded={end}
            />
          )}
        </View>
      </View>
    </InTheAir>
  );
}

function FlyingBubble({
  text,
  from,
  to,
  moved,
  onLanded,
}: {
  readonly text: string;
  readonly from: TakeOff;
  readonly to: Place;
  readonly moved: SharedValue<number>;
  readonly onLanded: () => void;
}) {
  const { reading } = useChatLook();
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.set(
      withTiming(1, {
        duration: motionDurations.bubbleFlight,
        easing: motionWorkletEasings.settle,
      }),
    );
    const timer = setTimeout(onLanded, LANDED_MS);
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-deps -- It takes off once.
  }, []);
  const middle = from.of === "middle";
  const wayX = from.x - (middle ? to.width / 2 : 0) - to.x;
  const wayY = from.y - (middle ? to.height / 2 : 0) - to.y;
  const flying = useAnimatedStyle(() => ({
    transform: [
      { translateX: wayX * (1 - progress.value) },
      { translateY: wayY * (1 - progress.value) + moved.value * progress.value },
    ],
  }));
  return (
    <Animated.View
      testID="flying-bubble"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className={`rounded-[22px] border px-[15px] py-[9px] ${
        to.filled ? "border-transparent bg-fill-primary" : "border-line-control bg-surface-canvas"
      }`}
      style={[styles.flying, { left: to.x, top: to.y, width: to.width, height: to.height }, flying]}
    >
      <Text className={`${to.filled ? "text-fg-on-primary" : "text-fg"} ${reading}`}>{text}</Text>
    </Animated.View>
  );
}

/** For the bubble of a message in the conversation: where the flight with this ID ends, and whether it is still in the air. */
export function useLanding(
  id: string | undefined,
  filled: boolean,
): { readonly place: RefObject<ViewInstance | null>; readonly inTheAir: boolean } {
  const air = use(InTheAir);
  const place = useRef<ViewInstance>(null);
  const inTheAir = id !== undefined && air.id === id;
  const { land } = air;
  // Measured before the list scrolls to it, so this is where it comes to rest.
  useLayoutEffect(() => {
    const box = inTheAir && place.current?.getBoundingClientRect();
    if (box) land({ x: box.x, y: box.y, width: box.width, height: box.height, filled });
    // oxlint-disable-next-line react/exhaustive-deps -- Once for each flight.
  }, [inTheAir]);
  return { place, inTheAir };
}

const styles = StyleSheet.create({
  flying: { position: "absolute" },
});
