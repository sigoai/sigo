import { createContext } from "react";

import type { MobileExplainerTarget } from "../mobile-launch.ts";

export interface MobileExplainerNavigation {
  service: URL;
  open: (target?: MobileExplainerTarget) => void;
}

export const MobileExplainerContext = createContext<MobileExplainerNavigation | undefined>(
  undefined,
);
