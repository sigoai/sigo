import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";

/** Counts what keeps the side menu shut. Undefined where a page has none. */
export const SideMenuHoldContext = createContext<Dispatch<SetStateAction<number>> | undefined>(
  undefined,
);

/** A row that is swiped aside needs the swipe to the right for itself, to close. */
export function useSideMenuHold(): (held: boolean) => void {
  const count = useContext(SideMenuHoldContext);
  const holds = useRef(false);
  const hold = (held: boolean) => {
    if (holds.current === held) return;
    holds.current = held;
    count?.((before) => before + (held ? 1 : -1));
  };
  useEffect(
    () => () => {
      if (holds.current) count?.((before) => before - 1);
      holds.current = false;
    },
    [count],
  );
  return hold;
}
