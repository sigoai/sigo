import { useEffect, useRef } from "react";
import { Alert } from "react-native";

import { probeService, SERVICE_NOT_SAVED, serviceProblemText } from "./service-switch.tsx";
import type { useServiceChoice } from "./use-service-choice.ts";

function reportFailure(reason: string) {
  Alert.alert("Could not open the invitation", reason);
}

/**
 * Gate for an invitation that names its own Service. A link must never change the Service by itself: the target is probed
 * like a typed address, then the user confirms its host. `onReady` runs once that Service is active, or at once when it
 * already is. A newer request replaces one that is still open.
 */
export function useServiceSwitchConfirmation({
  service: current,
  choose,
}: ReturnType<typeof useServiceChoice>) {
  const latest = useRef(0);
  useEffect(
    () => () => {
      latest.current += 1;
    },
    [],
  );

  return (target: URL, onReady: () => void) => {
    latest.current += 1;
    const request = latest.current;
    if (target.origin === current?.origin) {
      onReady();
      return;
    }
    void probeService(target).then((probe) => {
      if (latest.current !== request) return;
      if (!probe.ok) {
        reportFailure(serviceProblemText(probe));
        return;
      }
      Alert.alert(
        `Switch to ${target.host}?`,
        current
          ? `This invitation is on another server. Sigo will leave ${current.host} and use ${target.host} instead. Continue only if you trust it.`
          : `This invitation is on ${target.host}. Continue only if you trust this server.`,
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Switch server",
            onPress: () => {
              if (latest.current !== request) return;
              if (choose(target)) onReady();
              else reportFailure(SERVICE_NOT_SAVED);
            },
          },
        ],
      );
    });
  };
}
