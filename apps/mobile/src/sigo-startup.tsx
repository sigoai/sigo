// Mobile startup: fonts and launch links, query client and provider stack, and the app signals boundary.
import { createSigoQueryClient } from "@sigo/state/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { getLastNotificationResponse } from "expo-notifications";
import { useEffect, useRef, useState } from "react";
import { Linking } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { loadServiceChoice } from "./account/service-choice.ts";
import { AppSignalsContext, createAppSignals } from "./app-signals.ts";
import { resolveMobileLaunch } from "./mobile-launch.ts";
import { ScreenModalHostProvider } from "./page-header/screen-modal.tsx";
import { useAppFonts } from "./platform/theme/fonts.ts";
import { ThemeProvider } from "./platform/theme/ThemeProvider.tsx";
import { bindMobileAccessQueries, restoreMobileAccessFences } from "./security/access-scopes.ts";
import { sigoStyles as styles } from "./sigo-styles.ts";
import { MobileScreen } from "./sigo.tsx";
import { migrateMobilePreferences } from "./storage/preferences-storage.ts";
import { SheetPresenceProvider } from "./ui/infra/sheet-presence/SheetPresenceProvider.tsx";

/** Server state cache (the computer list, open computer, approve request), using React Query like Web. */
const queryClient = createSigoQueryClient();
bindMobileAccessQueries(queryClient);
restoreMobileAccessFences();

export function Sigo() {
  const [signals] = useState(createAppSignals);
  useEffect(() => signals.attach(), [signals]);
  return (
    <AppSignalsContext value={signals}>
      <MobileStartup />
    </AppSignalsContext>
  );
}

function MobileStartup() {
  const fontsReady = useAppFonts();
  const [launch, setLaunch] = useState<ReturnType<typeof resolveMobileLaunch>>();
  const stopStartupLinks = useRef<() => void>(undefined);
  const ready = fontsReady && launch !== undefined;

  useEffect(() => {
    let active = true;
    let migrated = false;
    let incoming: string | undefined;

    function settle(url: string | null, notification: boolean) {
      setLaunch(resolveMobileLaunch(url, notification, loadServiceChoice()));
    }

    const urls = Linking.addEventListener("url", ({ url }) => {
      incoming = url;
      if (migrated) settle(url, false);
    });
    const stop = () => urls.remove();
    stopStartupLinks.current = stop;
    void Promise.all([migrateMobilePreferences(), Linking.getInitialURL().catch(() => null)]).then(
      ([, initial]) => {
        if (!active) return;
        migrated = true;
        settle(
          incoming ?? initial ?? null,
          incoming === undefined && getLastNotificationResponse() != null,
        );
      },
    );
    return () => {
      active = false;
      stopStartupLinks.current?.();
      stopStartupLinks.current = undefined;
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    stopStartupLinks.current?.();
    stopStartupLinks.current = undefined;
  }, [ready]);

  if (!ready) return null;
  return (
    <GestureHandlerRootView style={styles.root}>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <SafeAreaProvider>
            <KeyboardProvider>
              <SheetPresenceProvider>
                <ScreenModalHostProvider>
                  <MobileScreen launch={launch} />
                </ScreenModalHostProvider>
              </SheetPresenceProvider>
            </KeyboardProvider>
          </SafeAreaProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}
