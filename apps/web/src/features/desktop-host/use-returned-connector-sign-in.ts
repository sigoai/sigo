import { useEffect } from "react";

import { deliverSignInAnswer } from "../connectors/connector-sign-in.ts";
import type { DesktopHost } from "./desktop-host.ts";

/**
 * Hands the answer of a sign-in that went through the system browser to the dialog that waits for
 * it. Every page of the window hears it; only the one that started the sign-in knows its `state`.
 */
export function useReturnedConnectorSignIn(
  desktopHost: Pick<DesktopHost, "onConnectorSignInReturned"> | undefined,
): void {
  useEffect(
    () => desktopHost?.onConnectorSignInReturned((answer) => deliverSignInAnswer(answer)),
    [desktopHost],
  );
}
