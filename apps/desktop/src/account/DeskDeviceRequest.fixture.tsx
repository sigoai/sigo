import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { InboxDeviceApproval } from "sigo-native";

import { readFixtureBoot } from "../settings/settings-fixture-frame.tsx";
import { Button, dialogOverMain, OutOfFocus } from "../ui/index.ts";
import { DeviceRequestDialog } from "./DeviceRequestDialog.tsx";

export const FIXTURE_BOARD = "DeskDeviceRequest";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [{ state: "waiting" }] as const;

const { state } = await readFixtureBoot();
const iphone: InboxDeviceApproval = {
  environmentId: "local",
  deviceId: "iphone",
  name: "iPhone",
  code: "K7QM-2XFD",
  expiresAtMs: Date.now() + 600_000,
};
const ipad: InboxDeviceApproval = { ...iphone, deviceId: "ipad", name: "iPad", code: "AB2C-3DEF" };
const requests = signal<readonly InboxDeviceApproval[]>([iphone]);
const held = signal(false);
const calls = signal<readonly string[]>([]);

// What happens under the open dialog, where no button of the page can be pressed.
const later: Readonly<Record<string, () => void>> = {
  newCode: () => requests.set([{ ...iphone, code: "WXYZ-2345" }]),
  gone: () => requests.set([]),
  held: () => held.set(true),
};
setTimeout(() => later[String(state["later"])]?.(), 500);

const answer = (call: string) => {
  calls.set([...calls(), call]);
  return Promise.resolve(state["refuse"] !== "true");
};

mount(() => (
  <Window id={FIXTURE_WINDOW_ID} defaultSize={FIXTURE_SIZE} title="DeskDeviceRequest Fixture">
    {() => (
      <OutOfFocus active={dialogOverMain}>
        <View class="flex-1 bg-surface-ground p-4 flex-row items-start gap-2">
          <Button
            size="sm"
            label="Ask again"
            onPress={() => requests.set([{ ...iphone, code: "WXYZ-2345" }])}
          />
          <Button size="sm" label="Second" onPress={() => requests.set([iphone, ipad])} />
          <Button size="sm" label="Let go" onPress={() => held.set(false)} />
          <Text testID="fixture-calls" class="text-fg-subtle">
            {() => `Calls: ${calls().join(" ")}`}
          </Text>
        </View>
        <DeviceRequestDialog
          requests={requests}
          held={held}
          source={{
            approve: (id, code) => answer(`approve:${id}:${code}`),
            deny: (id) => answer(`deny:${id}`),
          }}
        />
      </OutOfFocus>
    )}
  </Window>
));
