import {
  type AnimatedNode,
  type AnimatedValue,
  createAnimatedValue,
  effect,
  reduceMotion,
} from "nsh";

/** How long the light of a mark takes to go there and back (decision 0179). */
const LIGHT_MS = 1_600;
/** How long a wave takes to run along the tail of a folded row. */
const WAVE_MS = 1_800;
/** Dots this small need no more frames. */
const FRAME_RATE = 30;

interface Clock {
  readonly value: AnimatedValue;
  readonly period: number;
  users: number;
}

const lightClock: Clock = { value: createAnimatedValue(0), period: LIGHT_MS, users: 0 };
const waveClock: Clock = { value: createAnimatedValue(0), period: WAVE_MS, users: 0 };

/**
 * One native clock from 0 to 1 for all marks of a kind, so they move together and no JS runs
 * per frame. It runs only while a mark on screen moves.
 */
function useClock(clock: Clock, moving: () => boolean): void {
  effect(() => {
    if (!moving()) return;
    clock.users += 1;
    if (clock.users === 1) {
      void clock.value.keyframes([0, 1], {
        duration: clock.period,
        easing: "linear",
        iterations: "infinite",
        frameRate: FRAME_RATE,
      });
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
const WAVE_POINTS = Array.from({ length: 13 }, (_, i) => i / 12);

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
