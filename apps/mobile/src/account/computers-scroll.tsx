// Scroll container for the Spaces screens (SIGO-660). Inside the phone Spaces page (`computers-page.tsx`) it picks up
// the page scroll props: system content insets under the pinned native bar (large-title collapse, status-bar
// scroll-to-top) and the Android elevated-bar scroll tracking. Elsewhere (iPad sidebar) it is a plain FormScrollView.
import { createContext, use } from "react";
import type { ScrollViewProps } from "react-native";

import { FormScrollView, type FormScrollViewProps } from "../ui/index.ts";

export const ComputersScrollContext = createContext<ScrollViewProps>({});

/** Scroll props for the main ScrollView of a Spaces screen; empty outside the phone Spaces page. */
export function useComputersScrollProps(): ScrollViewProps {
  return use(ComputersScrollContext);
}

export function ComputersScrollView(props: FormScrollViewProps) {
  return <FormScrollView {...useComputersScrollProps()} {...props} />;
}
