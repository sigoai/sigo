import { mount, signal, Text, View } from "nsh";
import { SigoShortcuts, type WebSurfaceSnapshot } from "sigo-native";

import { makeFixtureLayoutSnapshot, makeFixtureWebSurface } from "../shell/fixture-snapshots.ts";
import { DesktopShortcutsBootstrap } from "./DesktopShortcutsBootstrap.tsx";

const KINDS = ["workbench", "page", "peek"] as const;

const layout = signal(makeFixtureLayoutSnapshot("dark", false, true));
const shortcuts = await SigoShortcuts.snapshot();
const webSurface = signal<WebSurfaceSnapshot>(makeFixtureWebSurface("dark"));

mount(() => (
  <View class="flex-1">
    <DesktopShortcutsBootstrap shortcuts={shortcuts} layout={layout} webSurface={webSurface} />
    {KINDS.map((kind) => (
      <View
        testID={`show-${kind}`}
        role="button"
        onPress={() => webSurface.set({ ...makeFixtureWebSurface("dark"), presentation: { kind } })}
      >
        <Text>{kind}</Text>
      </View>
    ))}
    <View
      testID="show-documents"
      role="button"
      onPress={() =>
        webSurface.set({
          ...webSurface(),
          presentation: { kind: "page" },
          activeRoute: "/payments/documents",
          findInView: false,
        })
      }
    >
      <Text>documents</Text>
    </View>
  </View>
));
