import {
  type AnimatedNode,
  type AnimatedValue,
  createAnimatedValue,
  Easing,
  effect,
  type KeyframeTiming,
  reduceMotion,
} from "nsh";

interface Clock {
  readonly value: AnimatedValue;
  readonly timing: KeyframeTiming;
  users: number;
}

function clock(duration: number, frameRate: number, easing: Easing = "linear"): Clock {
  return {
    value: createAnimatedValue(0),
    timing: { duration, frameRate, easing, iterations: "infinite" },
    users: 0,
  };
}

const lightClock = clock(1_600, 30);
const waveClock = clock(1_800, 30);
/** The wave of a Bot is slow, so 12 pictures a second are enough (decision 0265). A 120 Hz screen still gives about 48. */
const botClock = clock(2_000, 12);

/** The ten braille frames from decision 0008. Bits 0-2 run down the left, 3-5 down the right. */
const FRAMES = [0x0b, 0x19, 0x39, 0x38, 0x3c, 0x34, 0x26, 0x27, 0x07, 0x0f] as const;
const brailleClock = clock(FRAMES.length * 333, 3, Easing.steps(FRAMES.length));
const cycle = [...FRAMES, FRAMES[0]];
const positions = cycle.map((_, index) => index / FRAMES.length);

/** A dot is either on or off. Close the loop with the first frame. */
export function brailleOpacity(dot: number): number[] {
  return cycle.map((mask) => (mask >> dot) & 1);
}

/**
 * One native clock from 0 to 1 for all marks of a kind, so they move together and no JS runs
 * per frame. It runs only while a mark on screen moves.
 */
function useClock(clock: Clock, moving: () => boolean): void {
  effect(() => {
    if (!moving()) return;
    clock.users += 1;
    if (clock.users === 1) {
      void clock.value.keyframes([0, 1], clock.timing);
    }
    return () => {
      clock.users -= 1;
      if (clock.users === 0) void clock.value.stop();
    };
  });
}

/** Whether a mark moves: never when the person asks for less motion. */
export function movesWhile(working: () => boolean): () => boolean {
  return () => working() && !reduceMotion();
}

/** All working marks sample one native animation, including marks mounted mid-cycle. */
export function useBraille(moving: () => boolean): (dot: number) => AnimatedNode {
  useClock(brailleClock, moving);
  return (dot) =>
    brailleClock.value.interpolate({ inputRange: positions, outputRange: brailleOpacity(dot) });
}

/** The three places the light passes: near its start, in the middle, near its end. */
export type LightStep = 0 | 1 | 2;

const LIGHT_AT: Readonly<Record<LightStep, readonly number[]>> = {
  0: [0, 0.3, 0.7, 1],
  1: [0, 0.25, 0.5, 0.75, 1],
  2: [0, 0.2, 0.5, 0.8, 1],
};

/** A size or an opacity under a light that goes there and back. */
export function useLight(
  moving: () => boolean,
): (step: LightStep, low: number, middle: number, high: number) => AnimatedNode {
  useClock(lightClock, moving);
  return (step, low, middle, high) => {
    const outputRange =
      step === 0
        ? [high, low, low, high]
        : step === 1
          ? [middle, high, middle, high, middle]
          : [low, low, high, low, low];
    return lightClock.value.interpolate({ inputRange: [...LIGHT_AT[step]], outputRange });
  };
}

/** Points where a wave is sampled. The straight lines between them are not seen at this size. */
export const WAVE_POINTS = Array.from({ length: 13 }, (_, i) => i / 12);

/** A size under a wave that runs to the right. `phase` is where in the wave it starts. */
export function useWave(moving: () => boolean): (phase: number, size: number) => AnimatedNode {
  useClock(waveClock, moving);
  return (phase, size) =>
    waveClock.value.interpolate({
      inputRange: WAVE_POINTS,
      outputRange: WAVE_POINTS.map(
        (at) => size * (0.72 + 0.33 * Math.cos(phase - at * 2 * Math.PI)),
      ),
    });
}

/** The size of a dot of a Bot. `sizes` are taken at even steps through one round of its wave. */
export function useBotWave(moving: () => boolean): (sizes: readonly number[]) => AnimatedNode {
  useClock(botClock, moving);
  return (sizes) =>
    botClock.value.interpolate({ inputRange: [...WAVE_POINTS], outputRange: [...sizes] });
}
