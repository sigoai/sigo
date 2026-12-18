import { createContext } from "react";

/**
 * Role of a main-area layer in the window: `active` is currently visible; `source` is the prior view retained while
 * opening elsewhere (no input); `hidden` stays mounted in the background without displaying or taking control.
 */
export const WindowSceneRole = createContext<"active" | "source" | "hidden">("active");
