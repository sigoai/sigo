import { mount, signal, Text, View } from "nsh";
import { SigoWebSurface, type WebSurfaceSnapshot } from "sigo-native";

import { askOnce, Button, dialogOverMain, OutOfFocus, QuestionDialog } from "../ui/index.ts";
import { stageKind, stageRoute } from "./web-stage.ts";
import { WebDialogView } from "./WebDialogView.tsx";

const NEW_BOT = "/computers/env-local/bots/new";
const BOT = "/computers/env-local/bots/b-1";
const web = signal<WebSurfaceSnapshot>((await SigoWebSurface.snapshot())());
const last = signal("none");

function set(change: Partial<WebSurfaceSnapshot>) {
  web.set({ ...web(), ...change });
}

function newBotOver(behindRoute: string) {
  set({
    host: { kind: "loading", slow: false },
    presentation: { kind: "page" },
    activeTabId: "bot:new",
    activeRoute: NEW_BOT,
    activeTitle: "New Bot",
    dialog: true,
    behindRoute,
  });
}

mount(() => (
  <View class="relative flex-1">
    <OutOfFocus active={() => dialogOverMain() || web().dialog}>
      <Text>{() => `stage ${stageKind(web())} ${stageRoute(web())}`}</Text>
      <Text>{() => `last ${last()}`}</Text>
    </OutOfFocus>
    <WebDialogView
      webSurface={web}
      onRetry={() => last.set("retry")}
      onClose={() => {
        last.set(`close ${web().behindRoute}`);
        set({ presentation: { kind: "workbench" }, dialog: false, behindRoute: "" });
      }}
    />
    <View class="absolute top-0 inset-x-0 flex-row">
      <Button label="Over terminals" onPress={() => newBotOver("")} />
      <Button label="Over a page" onPress={() => newBotOver(BOT)} />
      <Button label="Ready" onPress={() => set({ host: { kind: "ready" } })} />
      <Button
        label="Fail"
        onPress={() => set({ host: { kind: "failed", reason: { kind: "unreachable" } } })}
      />
      <Button
        label="Ask"
        onPress={() =>
          askOnce({
            title: "Delete Nova?",
            description: "It cannot be undone.",
            action: "Delete",
            busy: "Deleting…",
            onConfirm: async () => {},
          })
        }
      />
    </View>
    <QuestionDialog />
  </View>
));
