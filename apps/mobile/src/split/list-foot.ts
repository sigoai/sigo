import { createContext, use } from "react";

/** On a wide screen the tabs stand over the end of the list. */
export const ListFootContext = createContext(0);

/** The room that a list leaves free at its end. */
export function useListEnd(): number {
  return 24 + use(ListFootContext);
}
