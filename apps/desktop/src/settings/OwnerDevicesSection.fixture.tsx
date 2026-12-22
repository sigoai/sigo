import { mount, setColorScheme, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { OwnerDevices, SigoDevicesModule } from "sigo-native";

import { Button } from "../ui/index.ts";
import { OwnerDevicesSection } from "./OwnerDevicesSection.tsx";

const theme = (await Storage.getItem("sigo_fixture_theme")) === "dark" ? "dark" : "light";
setColorScheme(theme);
const nowMs = Date.now();
const calls = signal<readonly string[]>([]);
const reachable = signal((await Storage.getItem("sigo_fixture_unreachable")) !== "true");
/** What the next decision reports: performed, cancelled, or changed since it was shown. */
const accepts = signal(true);

let state: OwnerDevices = {
  askBeforeConnecting: true,
  approvals: [
    {
      deviceId: "pixel",
      name: "Pixel 8",
      kind: "phone",
      code: "K7QM-2XFD",
      expiresAtMs: nowMs + 9 * 60_000,
    },
  ],
  devices: [
    {
      id: "iphone",
      name: "iPhone 17 Pro",
      kind: "phone",
      addedWithTicket: true,
      addedAtMs: new Date(2026, 10, 2).getTime(),
      online: true,
      confirmed: true,
    },
    {
      id: "chrome",
      name: "Chrome · work computer",
      kind: "browser",
      addedWithTicket: false,
      addedAtMs: nowMs,
      lastActiveAtMs: nowMs - 3 * 86_400_000,
      online: false,
      confirmed: false,
    },
  ],
  revoked: [],
};

function decide(call: string, next: () => OwnerDevices): Promise<boolean> {
  calls.set([...calls(), call]);
  if (!accepts()) return Promise.resolve(false);
  state = next();
  return Promise.resolve(true);
}

function revoke(id: string): OwnerDevices {
  return {
    ...state,
    devices: state.devices.filter((device) => device.id !== id),
    revoked: [...state.revoked, { id: `${id}-0123456789abcdef`, revokedAtMs: nowMs }],
  };
}

const source: SigoDevicesModule = {
  list: () => (reachable() ? Promise.resolve(state) : Promise.reject(new Error("offline"))),
  confirm: (id) =>
    decide(`confirm:${id}`, () => ({
      ...state,
      devices: state.devices.map((d) => (d.id === id ? { ...d, confirmed: true } : d)),
    })),
  revoke: (id, name) => decide(`revoke:${id}:${name}`, () => revoke(id)),
  revokeNow: (id) => decide(`revokeNow:${id}`, () => revoke(id)),
  restore: (id) =>
    decide(`restore:${id}`, () => ({
      ...state,
      revoked: state.revoked.filter((d) => d.id !== id),
    })),
  approve: (id, code) =>
    decide(`approve:${id}:${code}`, () => ({
      ...state,
      approvals: state.approvals.filter((request) => request.deviceId !== id),
    })),
  deny: (id) =>
    decide(`deny:${id}`, () => ({
      ...state,
      approvals: state.approvals.filter((request) => request.deviceId !== id),
    })),
  setAskBeforeConnecting: (ask) =>
    decide(`ask:${ask}`, () => ({ ...state, askBeforeConnecting: ask })),
};

mount(() => (
  <Window id="fixture" title="Devices" defaultSize={{ width: 640, height: 820 }}>
    {() => (
      <View class="flex-1 gap-3 p-4 bg-surface-ground">
        <OwnerDevicesSection
          visible={() => true}
          onAddPhone={() => calls.set([...calls(), "addPhone"])}
          source={source}
        />
        <View class="flex-row gap-2">
          <Button size="sm" label="Refuse decisions" onPress={() => accepts.set(false)} />
          <Button size="sm" label="Reconnect" onPress={() => reachable.set(true)} />
        </View>
        <Text testID="fixture-calls">{() => `Calls: ${calls().join(" ")}`}</Text>
      </View>
    )}
  </Window>
));
