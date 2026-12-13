// Gallery: composite patterns -- notices, loading/empty/error states, list rows, settings groups, bottom actions.
import type { GalleryEntry } from "../gallery-types.ts";
import { patternFeedbackStateEntries } from "./patterns-feedback-states.tsx";
import { patternFeedbackSurfaceEntries } from "./patterns-feedback-surfaces.tsx";

export const patternFeedbackEntries: readonly GalleryEntry[] = [
  ...patternFeedbackStateEntries,
  ...patternFeedbackSurfaceEntries,
];
