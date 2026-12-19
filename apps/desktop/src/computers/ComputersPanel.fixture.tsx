import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { ComputersSnapshot } from "sigo-native";

import { ComputersPanel } from "./ComputersPanel.tsx";

function baseSnapshot(overrides: Partial<ComputersSnapshot> = {}): ComputersSnapshot {
  return {
    signedIn: true,
    quota: 3,
    filter: "all",
    activeEnvironmentId: "env-local",
    activeSpaceId: "sp-alpha",
    activePaneId: "pane-0",
    activeTerminalId: "t1",
    opening: false,
    openingEnvironmentId: "",
    canGoBack: false,
    canGoForward: false,
    removeConfirmEnvironmentId: "",
    removeConfirmName: "",
    computers: [
      {
        environmentId: "env-local",
        name: "MacBook Pro",
        isSelf: true,
        status: "online",
        serviceOnline: true,
        generation: "g1",
        verificationCode: "",
        pendingExpiresAtMs: 0,
        statusMessage: "Online",
        canCreate: true,
        canRemove: false,
        spaces: [
          {
            id: "sp-alpha",
            name: "alpha",
            coreId: "core-1",
            checkoutDirectory: "/tmp/alpha",
            firstTerminalId: "t1",
          },
        ],
        terminalCount: 1,
      },
      {
        environmentId: "env-tokyo",
        name: "vps-tokyo",
        isSelf: false,
        status: "pending_approval",
        serviceOnline: true,
        generation: "g2",
        verificationCode: "K7QM-2XFD",
        pendingExpiresAtMs: 99_000,
        statusMessage: "Waiting for approval on this computer",
        canCreate: false,
        canRemove: false,
        spaces: [],
        terminalCount: 0,
      },
      {
        environmentId: "env-offline",
        name: "home-mini",
        isSelf: false,
        status: "offline",
        serviceOnline: false,
        generation: "g3",
        verificationCode: "",
        pendingExpiresAtMs: 0,
        statusMessage: "Computer offline",
        canCreate: false,
        canRemove: true,
        spaces: [],
        terminalCount: 0,
      },
    ],
    inbox: [],
    revision: 1,
    ...overrides,
  };
}

const snap = signal<ComputersSnapshot>(baseSnapshot());

const showRefused = () => {
  const current = baseSnapshot();
  const tokyo = current.computers[1]!;
  snap.set(
    baseSnapshot({
      computers: [
        {
          ...tokyo,
          status: "refused",
          verificationCode: "",
          statusMessage: "This computer refused access",
        },
      ],
      removeConfirmEnvironmentId: "env-offline",
      removeConfirmName: "home-mini",
      revision: 2,
    }),
  );
};

mount(() => (
  <Window id="computers-fixture" title="Computers Panel Fixture">
    {() => (
      <View class="flex-1 flex-col gap-2 p-4">
        <View onPress={showRefused}>
          <Text>Switch to refused state</Text>
        </View>
        <ComputersPanel computers={snap} />
      </View>
    )}
  </Window>
));
