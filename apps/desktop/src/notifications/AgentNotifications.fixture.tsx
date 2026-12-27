import { mount, signal, Text } from "nsh";
import { Window } from "nsh/desktop";

import { Button } from "../ui/index.ts";
import { openPressedNotice } from "./AgentNotifications.tsx";

const NOTICE_ID = JSON.stringify({
  kind: "botConversation",
  environmentId: "env",
  botId: "iris",
  taskId: "task",
});
const windowRequests = signal(0);

mount(() => (
  <Window id="notifications-fixture" title="Notifications fixture">
    {() => (
      <>
        <Button
          testID="press-notice"
          label="Press notification"
          onPress={() =>
            openPressedNotice(NOTICE_ID, () => windowRequests.set(windowRequests() + 1))
          }
        />
        <Text>{() => `Window requests: ${windowRequests()}`}</Text>
      </>
    )}
  </Window>
));
