import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { LendableVm, LendingBotVm } from "sigo-native";

import { makeFixtureInboxEntry, makeFixtureSidebarInbox } from "../shell/fixture-snapshots.ts";
import { Button, ToastViewport } from "../ui/index.ts";
import { LendDialogHost, nativeLendActions } from "./index.ts";

const PR: LendingBotVm = {
  botId: "pr",
  name: "PR acceptance",
  avatar: { seed: 4111, tone: 1 },
  modelReady: true,
};
const NOVA: LendingBotVm = { ...PR, botId: "nova", name: "Nova", avatar: { seed: 77, tone: 3 } };
const READY: LendableVm = {
  reason: null,
  agentName: "Claude Code",
  machineName: "",
  permissionMode: "doesNotAsk",
  bots: [PR, NOVA],
  loan: null,
};

const entry = makeFixtureInboxEntry({ title: "SIGO-13 wrap-up" });
const inbox = signal(makeFixtureSidebarInbox({ entries: [entry] }));
const lendable = signal(READY);
const result = signal<"lent" | "refused" | "unconfirmed">("lent");
const sent = signal<readonly string[]>([]);
const last = signal("none");

mount(() => (
  <Window id="fixture" title="Lend" defaultSize={{ width: 720, height: 480 }}>
    {() => (
      <View class="flex-1 bg-surface-ground">
        <View class="flex-row flex-wrap gap-1">
          <Button testID="lend" label="Lend" onPress={() => nativeLendActions.lend(entry)} />
          <Button
            testID="unconfirmed"
            label="No answer"
            onPress={() => result.set("unconfirmed")}
          />
          <Button testID="refused" label="No" onPress={() => result.set("refused")} />
          <Button testID="confirmed" label="Answer" onPress={() => result.set("lent")} />
          <Button
            testID="no-conversation"
            label="No conversation"
            onPress={() => lendable.set({ ...READY, reason: "noConversation" })}
          />
          <Button
            testID="offline"
            label="Offline"
            onPress={() =>
              inbox.set(makeFixtureSidebarInbox({ entries: [{ ...entry, computerOffline: true }] }))
            }
          />
        </View>
        <Text testID="last">{() => last()}</Text>
        <Text testID="sent">
          {() => `${sent().length} sent, ${new Set(sent()).size} different`}
        </Text>
        <LendDialogHost
          inbox={inbox}
          isThisComputer={() => true}
          onStep={(step) => last.set(step)}
          calls={{
            checkLendable: async () => lendable(),
            lendTerminal: async (_target, botId, operationId) => {
              sent.set([...sent(), `${botId} ${operationId}`]);
              return result();
            },
          }}
        />
        <ToastViewport />
      </View>
    )}
  </Window>
));
