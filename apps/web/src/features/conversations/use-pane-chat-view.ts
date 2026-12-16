import type { ChatView } from "@sigo/conversations/headless";
import { useState } from "react";

import {
  readViewportPreference,
  removeViewportPreference,
  saveViewportPreference,
} from "../settings/viewport-preferences.ts";

const DETAILED = 1;

/** How much of the agent's process a pane's Chat shows (decision 0150), kept per pane like its font size. */
export function usePaneChatView(key: string): {
  readonly view: ChatView;
  readonly setView: (view: ChatView) => void;
} {
  const [view, setShown] = useState<ChatView>(() =>
    readViewportPreference(key, 0) === DETAILED ? "detailed" : "normal",
  );
  return {
    view,
    setView: (next) => {
      setShown(next);
      if (next === "detailed") saveViewportPreference(key, DETAILED);
      else removeViewportPreference(key);
    },
  };
}
