import { useEffect, useRef, type RefObject } from "react";

/**
 * Whether the native sheet body is still alive for the current presentation (call at the body root so inner remounts are not mistaken for sheet close).
 * The native sheet lazily mounts its body and unmounts upon dismissal, remounting on each presentation --
 * "this body instance unmounted" means "this presentation has closed".
 * Returns the ref itself: read `.current` inside async callbacks.
 */
export function useSheetBodyAlive(): RefObject<boolean> {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return alive;
}
