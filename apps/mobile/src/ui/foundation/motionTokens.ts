// Animation duration / easing tokens. Use values from here for new animations instead of literals (ADR-0122 decision 3).
// Values come from the shared scale `platform/theme/motion.generated.ts` (sourced from packages/design-tokens, ADR-0010);
// this maps "component semantics -> scale tier": distinct names on the same tier are intentional so tuning one component never shifts another.
// Purely visual, zero-business constants live in src/ui/ (consistent with palette.ts in platform/theme: themes switch at runtime via provider/hook, durations do not).
import { BRAND_LOADING } from "@sigo/design-tokens";
import { cubicBezier, Easing } from "react-native-reanimated";

import {
  generatedMotionDurations as D,
  generatedMotionEasings as E,
} from "../../platform/theme/motion.generated.ts";

export const motionDurations = {
  /** Remote logo cross-fade (expo-image transition) */
  imageFade: D.instant,
  /** Panel content fade in/out */
  fade: D.fast,
  /** Tab indicator translation */
  indicator: D.base,
  /** Boxed input floating label two-state transition (ADR-0136 decision 2). */
  fieldLabel: D.base,
  /** Toggle thumb slide, press stretch, and track color transition, paired with `motionEasings.toggle`. */
  toggle: D.moderate,
  /** Skeleton pulse cycle (aligned with Tailwind `animate-pulse` 2s) */
  skeletonPulse: D.pulse,
  /** One turn of the working mark: ten frames of a third of a second, as on the desktop (decision 0008). */
  stateMark: 3330,
  /** The light that goes once through the words of what an agent does now. */
  workingText: D.pulse,
  /** Sigo halftone loading wave. */
  brandLoading: BRAND_LOADING.cycleMs,
  /** Sheet exit */
  sheetExit: D.base,
  /** Sheet enter */
  sheetEnter: D.moderate,
  /** Terminal message box and arrow pad fading in and out above the key bar (decision 0200). */
  terminalInput: D.fast,
  /**
   * Chat composer: its text lifting above the toolbar row and the pill growing or shrinking with the draft's lines,
   * paired with `motionWorkletEasings.composerResize`.
   */
  composerResize: D.base,
  /** Chat's "New messages" button fading in and out above the composer. */
  jumpToLatest: D.moderate,
  /** A message or an answer on its way to its place in the conversation (decision 0279). */
  bubbleFlight: D.slow,
  /** The card at the bottom of a chat opening from the message field and folding back into it. */
  unfold: D.slow,
  /** The first words of a reply coming out of the line that said what the Bot does. */
  bubbleGrow: D.slow,
  /** The light over what waits, coming on from its middle. */
  lightOpen: D.surface,
  /** New words in the place of others, such as what a Bot does now. */
  words: D.moderate,
  /** A row on its way to another group of its list. */
  rowSlide: D.slow,
  /** A button getting smaller under the finger, and back. */
  press: D.instant,
  /** How long the tick of an accepted result stays before its card folds. */
  acceptedHold: 620,
  /** Global drawer fade in/out under "Reduce Motion" (ADR-0286 section 5: fade 200ms without translation). */
  drawerFade: D.base,
} as const;

// Easing tokens (Reanimated 4 CSS `transitionTimingFunction`). No overshoot in interactive surfaces (ADR-0010):
// all scale curve y-values stay within [0, 1], guarded by motion.test.ts in packages/design-tokens.
export const motionEasings = {
  /** Floating label two-state transition curve (design `cubic-bezier(.22,.7,.24,1)`, ADR-0136 decision 2). */
  fieldLabel: cubicBezier(...E.emphasized),
  /** `Toggle` thumb: fast out, soft settle. */
  toggle: cubicBezier(...E.emphasized),
  /** Global drawer fade under "Reduce Motion": element changes state in place. */
  drawerFade: cubicBezier(...E.standard),
  /** Whatever comes to rest in a chat or a list: fast out, soft settle. */
  settle: cubicBezier(...E.emphasized),
  /** Skeleton pulse curve (from Tailwind `animate-pulse`). */
  skeletonPulse: cubicBezier(...E.pulse),
  /** The light in `WorkingText` keeps one speed. */
  workingText: "linear",
  /** Native CSS equivalent of the easing in BrandHalftone. */
  brandLoading: "ease-in-out",
} as const;

// Worklet easings for `withTiming` (Reanimated `Easing`), for animations driven by shared values rather than CSS transitions.
export const motionWorkletEasings = {
  /** Composer pill height: settles softly into the new line count, like the keyboard it rides on. */
  composerResize: Easing.bezier(...E.emphasized),
  /** A bubble or a row that comes to rest. */
  settle: Easing.bezier(...E.emphasized),
} as const;
