import { LazyMotion, MotionConfig } from "motion/react";
import type { ReactNode } from "react";

import { defaultTransition } from "./presets.ts";

const loadFeatures = () => import("./features.ts").then(({ motionFeatures }) => motionFeatures);

/**
 * App-wide motion root, mounted once at the app root (ADR-0010).
 *
 * - `LazyMotion strict`: loads feature bundle asynchronously; throws on accidental use of full `motion.*` components, enforcing `m.*`.
 * - `reducedMotion="user"`: respects system "Reduce Motion" by skipping translation/scale while keeping opacity and color.
 *   Desktop Electron reads this macOS setting directly.
 * - `transition`: default preset when call sites omit a transition (`base` + `standard`).
 * - `skipAnimations`: snaps all animations to their end state in tests and unmounts `AnimatePresence` exits immediately.
 */
export function MotionProvider({
  children,
  skipAnimations = false,
}: {
  children: ReactNode;
  skipAnimations?: boolean;
}) {
  return (
    <LazyMotion features={loadFeatures} strict>
      <MotionConfig
        reducedMotion="user"
        transition={defaultTransition}
        skipAnimations={skipAnimations}
      >
        {children}
      </MotionConfig>
    </LazyMotion>
  );
}
