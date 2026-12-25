import { createAnimatedValue, effect, reduceMotion, signal, Text, View } from "nsh";

/** The light goes through the words from left to right once in this time (decision 0199). */
const PASS_MS = 2000;
const FRAME_RATE = 30;
/** The lit part, as wide as this part of the words, and at least so many points. */
const LIGHT_PART = 0.56;
const LIGHT_MIN = 48;

const pass = createAnimatedValue(0);
let users = 0;

/** One native clock for all words that run, so no JS runs for a frame. */
function usePass(): void {
  effect(() => {
    if (reduceMotion()) return;
    users += 1;
    if (users === 1) {
      void pass.keyframes([0, 1], {
        duration: PASS_MS,
        easing: "linear",
        iterations: "infinite",
        frameRate: FRAME_RATE,
      });
    }
    return () => {
      users -= 1;
      if (users === 0) void pass.stop();
    };
  });
}

const passing = (from: number, to: number) =>
  pass.interpolate({ inputRange: [0, 1], outputRange: [from, to] });

export interface WorkingTextProps {
  readonly text: string;
  /** Size and font of the words; the colors are its own. */
  readonly class?: string;
  readonly testID?: string;
}

/**
 * Words of something that runs now: a light goes through them. Never a mark or a spinner. With
 * reduced motion they stand still.
 *
 * NSH cannot fill text with a gradient, so a soft window moves over a brighter copy of the words,
 * and the copy moves back by the same way inside it.
 */
export function WorkingText(props: WorkingTextProps) {
  usePass();
  const width = signal(0);
  const look = () => props.class ?? "text-(--text-body-lg)";
  const move = () => {
    const light = Math.max(LIGHT_MIN, width() * LIGHT_PART);
    return { light, window: passing(-light, width()), words: passing(light, -width()) };
  };
  return (
    <View
      class="relative min-w-0 shrink overflow-hidden"
      {...(props.testID !== undefined && { testID: props.testID })}
    >
      <Text
        class={`${look()} truncate ${reduceMotion() ? "text-fg-muted" : "text-fg-subtle"}`}
        onLayout={(event) => width.set(event.bounds.size.width)}
      >
        {props.text}
      </Text>
      {() => {
        if (reduceMotion() || width() === 0) return null;
        const { light, window, words } = move();
        return (
          <View
            accessibilityElementsHidden
            class="absolute inset-y-0 left-0 overflow-hidden"
            style={{
              pointerEvents: "none",
              width: light,
              transform: [{ translateX: window }],
              maskImage: "linear-gradient(90deg, transparent, black 50%, transparent)",
            }}
          >
            <View style={{ width: width(), transform: [{ translateX: words }] }}>
              <Text class={`${look()} truncate text-fg`}>{props.text}</Text>
            </View>
          </View>
        );
      }}
    </View>
  );
}
