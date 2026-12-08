import { useEffect, useState } from "react";

import { forgetRelayConnections } from "../environment/relay.ts";
import { loadServiceChoice, saveServiceChoice } from "./service-choice.ts";

/** Active Sigo service: loads the last selection on startup and persists changes immediately. */
export function useServiceChoice() {
  const [choice, setChoice] = useState<{ ready: boolean; service?: URL }>({ ready: false });

  useEffect(() => {
    let current = true;
    void loadServiceChoice().then((service) => {
      if (current) setChoice({ ready: true, ...(service && { service }) });
    });
    return () => {
      current = false;
    };
  }, []);

  function choose(service: URL) {
    // Relay connections are cached per service; do not reuse old tunnels after switching services.
    forgetRelayConnections();
    setChoice({ ready: true, service });
    void saveServiceChoice(service).catch(() => undefined);
  }

  return { ...choice, choose };
}
