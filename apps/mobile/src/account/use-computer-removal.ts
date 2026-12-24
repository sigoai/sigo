import type { EnvironmentRemovalResult } from "@sigo/accounts/contract";
import { accountQueryKeys } from "@sigo/accounts/headless";
import type { AccountEnvironments } from "@sigo/relay/contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert } from "react-native";

import { accountApi, AccountSessionExpired } from "./account-api.ts";
import type { Computer } from "./use-computers.ts";

// Remove an offline computer from the account (decisions 0103 and 0190, board IOSSpaces): the system alert asks first
// and says why nothing was removed. The words are those of the board DeskDevices.

const BODY = "It leaves your account. Everything on it stays, and signing in there adds it again.";

/**
 * The link generation guards against a computer that signed in again, but it does not change when the same link
 * reconnects. The list is therefore read once more, so a computer that is back online is kept.
 */
async function removeOfflineComputer(
  service: URL,
  computer: Computer,
  generation: string,
): Promise<EnvironmentRemovalResult> {
  const api = accountApi(service);
  const { environments } = await api.readEnvironments();
  if (environments.find(({ id }) => id === computer.id)?.online) return "link_changed";
  return api.removeEnvironment(computer.id, generation);
}

export interface ComputerRemoval {
  readonly removing: boolean;
  /** Asks, then removes. Absent for a computer that cannot be removed: online, or listed by an older Service. */
  readonly ask: (() => void) | undefined;
}

export function useComputerRemoval(service: URL, computer: Computer): ComputerRemoval {
  const client = useQueryClient();
  const queryKey = accountQueryKeys.environments(service.origin);
  const { id, name, online, generation } = computer;

  const removal = useMutation({
    mutationFn: (linked: string) => removeOfflineComputer(service, computer, linked),
    retry: false,
    networkMode: "always",
    async onSuccess(outcome, linked) {
      if (outcome === "link_changed") {
        Alert.alert(
          `Remove ${name}?`,
          `${name} came back online just now, so it was not removed.`,
          [{ text: "Close", style: "cancel" }],
        );
      } else if (outcome === "unlink_pending") {
        confirm(linked, `${name} is still signing off. Try again in a minute.`);
      } else {
        // A list read that started before the removal must not bring the computer back.
        await client.cancelQueries({ queryKey, exact: true });
        client.setQueryData<AccountEnvironments>(
          queryKey,
          (current) =>
            current && {
              ...current,
              environments: current.environments.filter((listed) => listed.id !== id),
            },
        );
      }
    },
    onError(error, linked) {
      // The list read below reports the ended session, which returns to sign-in.
      if (error instanceof AccountSessionExpired) return;
      confirm(linked, "It was not removed. Check your network, then try again.");
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey, exact: true });
    },
  });

  function confirm(linked: string, problem?: string) {
    Alert.alert(`Remove ${name}?`, problem ? `${BODY}\n\n${problem}` : BODY, [
      { text: "Cancel", style: "cancel" },
      { text: "Remove", style: "destructive", onPress: () => removal.mutate(linked) },
    ]);
  }

  return {
    removing: removal.isPending,
    ask: online || !generation ? undefined : () => confirm(generation),
  };
}
