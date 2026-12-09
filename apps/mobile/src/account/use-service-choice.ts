import { useStore } from "@sigo/state/react";
import { useMemo } from "react";

import { serviceChoiceStore } from "../storage/preferences-storage.ts";
import { loadServiceChoice, saveServiceChoice } from "./service-choice.ts";

function chooseService(next: URL): boolean {
  try {
    saveServiceChoice(next);
    return true;
  } catch {
    return false;
  }
}

/** Active Sigo Service, with a synchronous snapshot on the first render. */
export function useServiceChoice() {
  const origin = useStore(serviceChoiceStore, (value) => value);
  const service = useMemo(() => loadServiceChoice(origin), [origin]);

  return { service, choose: chooseService };
}
