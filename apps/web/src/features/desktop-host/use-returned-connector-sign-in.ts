import { invalidateConnectors } from "@sigo/connectors/headless";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { toast } from "../../ui/index.ts";
import {
  signedInText,
  signInProblem,
  takeReturnedSignIn,
} from "../connectors/connector-sign-in.ts";
import { environmentClient, environmentKey } from "../environment/environment-api.ts";
import type { DesktopHost } from "./desktop-host.ts";

/**
 * Finishes a sign-in to a connector that went through the system browser. The page that started it
 * never left, so its list is read again and a notice says how it ended.
 */
export function useReturnedConnectorSignIn(
  desktopHost: Pick<DesktopHost, "onConnectorSignInReturned"> | undefined,
): void {
  const queryClient = useQueryClient();
  useEffect(
    () =>
      desktopHost?.onConnectorSignInReturned((answer) => {
        const returned = takeReturnedSignIn(answer);
        // The answer to an older attempt, or a link that somebody made.
        if (!returned) return;
        const { name, environmentId } = returned.signIn;
        const client = environmentClient({ via: "local", environmentId });
        void returned.complete(client.rpc).then(
          ({ connection }) => {
            toast.success(signedInText(connection));
            return invalidateConnectors(queryClient, environmentKey(client.target));
          },
          (error: unknown) => {
            toast.error(`${name} is not connected. ${signInProblem(error)}`);
          },
        );
      }),
    [desktopHost, queryClient],
  );
}
