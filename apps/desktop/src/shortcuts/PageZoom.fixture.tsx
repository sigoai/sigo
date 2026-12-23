import { mount, signal, Text, View } from "nsh";
import { SigoShortcuts, type WebSurfaceSnapshot } from "sigo-native";

import { makeFixtureWebSurface } from "../shell/fixture-snapshots.ts";
import { DesktopShortcutsBootstrap } from "./DesktopShortcutsBootstrap.tsx";

const KINDS = ["workbench", "home", "page", "peek"] as const;

const shortcuts = await SigoShortcuts.snapshot();
const webSurface = signal<WebSurfaceSnapshot>(makeFixtureWebSurface("dark"));

mount(() => (
  <View class="flex-1">
    <DesktopShortcutsBootstrap shortcuts={shortcuts} webSurface={webSurface} />
    {KINDS.map((kind) => (
      <View
        testID={`show-${kind}`}
        role="button"
        onPress={() => webSurface.set({ ...webSurface(), presentation: { kind } })}
      >
        <Text>{kind}</Text>
      </View>
    ))}
  </View>
));
