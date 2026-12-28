import { useEffect } from "react";
import { Alert } from "react-native";

import type { MobileDestination } from "../../mobile-launch.ts";

/** Says that a sign-in was lost: Sigo was closed while the page of the service was open, and the answer opened it. */
export function useLostSignIn(destination: MobileDestination | undefined): void {
  const lost = destination?.kind === "lost_connector_sign_in";
  useEffect(() => {
    if (lost)
      Alert.alert(
        "The sign-in was not finished",
        "Sigo was closed while your browser was open. Nothing was changed. Open your Bot, then tap Reconnect in its Connectors.",
      );
  }, [lost]);
}
