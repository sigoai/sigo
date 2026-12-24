import { useState } from "react";
import { ActivityIndicator, Alert } from "react-native";

import { Callout, SettingsGroup, SettingsRow } from "../ui/index.ts";
import { AppleRevokeError, StaleSessionError } from "./account-client.ts";
import { useAccountComputerCount } from "./use-computers.ts";

// In-app Account deletion (App Store Review Guideline 5.1.1(v)). No dedicated design board: placed at the
// bottom of "My computers" using IOSSettings inset-grouped style, confirmed via a destructive system Alert;
// copy matches Web account deletion.

type Failure = "stale" | "apple" | "failed";

const FAILURE_TEXT: Record<Failure, string> = {
  stale: "To confirm it's you, sign out and sign in again before deleting your account.",
  apple:
    "Could not revoke Sign in with Apple right now. Your account was not deleted. Please try again later.",
  failed: "Could not delete your account. Please try again.",
};

function failureOf(error: unknown): Failure {
  if (error instanceof StaleSessionError) return "stale";
  if (error instanceof AppleRevokeError) return "apple";
  return "failed";
}

function consequence(computers: number | undefined) {
  if (computers === undefined) return "All computers on this account will be unlinked";
  if (computers === 0) return "There are no computers on this account";
  if (computers === 1) return "1 computer will be unlinked";
  return `${computers} computers will be unlinked`;
}

export function DeleteAccountGroup({
  service,
  name,
  onDelete,
}: {
  service: URL;
  name: string;
  onDelete: () => Promise<void>;
}) {
  const computers = useAccountComputerCount(service);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<Failure>();

  function remove() {
    setPending(true);
    setFailure(undefined);
    // On success the Account screen switches to the welcome view, so no further state update here.
    onDelete().catch((error: unknown) => {
      setFailure(failureOf(error));
      setPending(false);
    });
  }

  function confirm() {
    if (pending) return;
    Alert.alert(
      `Delete account ${name}?`,
      `${consequence(computers)}. No device will be able to open them through this account afterward. Trusted devices on each computer can still connect, and each computer will show "Account unlinked". This cannot be undone.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Delete account", style: "destructive", onPress: remove },
      ],
    );
  }

  return (
    <>
      {failure && (
        <Callout tone="destructive" alert testID="delete-account-failed">
          {FAILURE_TEXT[failure]}
        </Callout>
      )}
      <SettingsGroup footer="All computers on this account will be unlinked and sign-in records will be permanently removed. Trusted devices on each computer are unaffected.">
        <SettingsRow
          label="Delete account"
          destructive
          onPress={confirm}
          accessibilityRole="button"
          accessibilityState={{ busy: pending, disabled: pending }}
          {...(pending && { control: <ActivityIndicator /> })}
        />
      </SettingsGroup>
    </>
  );
}
