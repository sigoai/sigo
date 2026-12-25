import { Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { HomeTabBottomInsetContext, useHomeTabContext, type HomeTabKey } from "./homeTabContext.ts";

export function HomeTabScreen({ tab }: { readonly tab: HomeTabKey }) {
  const context = useHomeTabContext();
  const { bottom } = useSafeAreaInsets();
  return (
    // On iOS, tab safe area includes the tab bar; on Android, NativeTabs' native SafeAreaView reserves it so we avoid double-insetting.
    <HomeTabBottomInsetContext value={Platform.OS === "ios" ? bottom : 0}>
      <View
        style={styles.fill}
        className={
          tab === "computers" || (tab === "bots" && Platform.OS === "ios")
            ? "bg-surface-grouped"
            : "bg-surface-canvas"
        }
      >
        {context[tab]}
      </View>
    </HomeTabBottomInsetContext>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
