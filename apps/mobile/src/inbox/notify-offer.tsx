// The one line that offers notifications (board PhoneTerminals `askNotify`). It is there until this phone was asked, and
// gone after the answer, whatever it was: from then on `usePushPreferenceSync` registers the computers by itself.
import { getPermissionsAsync, PermissionStatus, requestPermissionsAsync } from "expo-notifications";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";

import { registerPushAll } from "../push-notifications.ts";
import { Button } from "../ui/index.ts";
import type { ComputerInbox } from "./account-inbox-feed.ts";

export function NotifyOffer({
  service,
  inboxes,
}: {
  readonly service: URL;
  readonly inboxes: readonly ComputerInbox[];
}) {
  const [unasked, setUnasked] = useState(false);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    let current = true;
    getPermissionsAsync().then(
      ({ status }) => {
        if (current) setUnasked(status === PermissionStatus.UNDETERMINED);
      },
      () => {
        // The system did not say: Settings, Notifications still has the way.
      },
    );
    return () => {
      current = false;
    };
  }, []);

  async function ask() {
    if (asking) return;
    setAsking(true);
    const answer = await requestPermissionsAsync().catch(() => undefined);
    setAsking(false);
    if (!answer) return;
    setUnasked(answer.status === PermissionStatus.UNDETERMINED);
    if (!answer.granted) return;
    const connected = inboxes.filter((inbox) => inbox.connected).map(({ computer }) => computer.id);
    // A computer that fails here is registered when it connects again.
    await registerPushAll(service, connected, new AbortController().signal).catch(() => undefined);
  }

  if (!unasked) return null;
  return (
    <View
      className="mx-[20px] mt-[22px] flex-row items-center gap-[12px] rounded-[26px] bg-fill-faint py-[8px] pl-[18px] pr-[8px]"
      testID="notify-offer"
    >
      <Text className="min-w-0 flex-1 text-body text-fg">Know when an agent needs you</Text>
      <Button
        variant="secondary"
        size="regular"
        className="px-[18px]"
        disabled={asking}
        testID="notify-offer-allow"
        onPress={() => void ask()}
      >
        Turn on
      </Button>
    </View>
  );
}
