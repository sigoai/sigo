// Dev build root: renders Sigo normally; switches to Gallery on `sigo://dev/gallery` deep link or the dev menu "Component Gallery" item.
// Required only inside the `__DEV__` branch of index.js; excluded from production bundles (verified by `bundle:check`).
import { useEffect, useState } from "react";
import { DevSettings, Linking, StyleSheet } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { useAppFonts } from "../platform/theme/fonts.ts";
import { ThemeProvider } from "../platform/theme/ThemeProvider.tsx";
import { Sigo } from "../sigo.tsx";
import { SheetPresenceProvider } from "../ui/infra/sheet-presence/SheetPresenceProvider.tsx";
import { GalleryScreen } from "./gallery/gallery-screen.tsx";

export const GALLERY_LINK = "sigo://dev/gallery";

function isGalleryLink(url: string | null | undefined): boolean {
  return url?.startsWith(GALLERY_LINK) === true;
}

function GalleryApp({ onClose }: { readonly onClose: () => void }) {
  const fontsReady = useAppFonts();
  if (!fontsReady) return null;
  return (
    <GestureHandlerRootView style={styles.root}>
      <ThemeProvider>
        <SafeAreaProvider>
          <SheetPresenceProvider>
            <GalleryScreen onClose={onClose} />
          </SheetPresenceProvider>
        </SafeAreaProvider>
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}

export function DevRoot() {
  const [gallery, setGallery] = useState(false);

  useEffect(() => {
    let current = true;
    void Linking.getInitialURL()
      .then((url) => {
        if (current && isGalleryLink(url)) setGallery(true);
      })
      .catch(() => undefined);
    const urls = Linking.addEventListener("url", ({ url }) => {
      if (isGalleryLink(url)) setGallery(true);
    });
    DevSettings.addMenuItem("Component Gallery", () => setGallery(true));
    return () => {
      current = false;
      urls.remove();
    };
  }, []);

  return gallery ? <GalleryApp onClose={() => setGallery(false)} /> : <Sigo />;
}

const styles = StyleSheet.create({ root: { flex: 1 } });
