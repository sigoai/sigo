// Dev build root: renders Sigo normally; switches to Gallery on `sigo://dev/gallery` deep link or the dev menu "Component Gallery" item,
// and to the conformance capture screen on `sigo://dev/gallery/capture` links, or when launched on iOS with the link in the
// `-SigoGalleryCapture <link>` argument (how the design conformance tooling opens it, without the "Open in Sigo?" prompt).
// Required only inside the `__DEV__` branch of index.js; excluded from production bundles (verified by `bundle:check`).
import { useEffect, useState } from "react";
import { DevSettings, Linking, LogBox, Platform, Settings, StyleSheet } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { useAppFonts } from "../platform/theme/fonts.ts";
import { ThemeProvider } from "../platform/theme/ThemeProvider.tsx";
import { Sigo } from "../sigo.tsx";
import { SheetPresenceProvider } from "../ui/infra/sheet-presence/SheetPresenceProvider.tsx";
import { GalleryCaptureScreen } from "./gallery/capture-screen.tsx";
import {
  GALLERY_CAPTURE_SETTING,
  parseCaptureLink,
  type CaptureRequest,
} from "./gallery/gallery-capture.ts";
import { GalleryScreen } from "./gallery/gallery-screen.tsx";

// The debugger hint covers the native tabs. Keep warnings in DevTools and errors on screen.
LogBox.ignoreLogs([/^Open debugger to view warnings\.$/]);

export const GALLERY_LINK = "sigo://dev/gallery";

function isGalleryLink(url: string | null | undefined): boolean {
  return url?.startsWith(GALLERY_LINK) === true;
}

/** The capture link passed as a launch argument; launch arguments land in the iOS user defaults for this launch only. */
function launchCapture(): CaptureRequest | undefined {
  if (Platform.OS !== "ios") return undefined;
  const link: unknown = Settings.get(GALLERY_CAPTURE_SETTING);
  return typeof link === "string" ? parseCaptureLink(link) : undefined;
}

function GalleryApp({
  onClose,
  capture,
}: {
  readonly onClose: () => void;
  readonly capture: CaptureRequest | undefined;
}) {
  const fontsReady = useAppFonts();
  if (!fontsReady) return null;
  return (
    <GestureHandlerRootView style={styles.root}>
      <ThemeProvider ignorePreference>
        <SafeAreaProvider>
          <KeyboardProvider>
            <SheetPresenceProvider>
              {capture === undefined ? (
                <GalleryScreen onClose={onClose} />
              ) : (
                <GalleryCaptureScreen request={capture} />
              )}
            </SheetPresenceProvider>
          </KeyboardProvider>
        </SafeAreaProvider>
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}

export function DevRoot() {
  const [capture, setCapture] = useState<CaptureRequest | undefined>(launchCapture);
  const [gallery, setGallery] = useState(capture !== undefined);

  useEffect(() => {
    let current = true;
    void Linking.getInitialURL()
      .then((url) => {
        if (!current || !isGalleryLink(url)) return;
        setCapture(parseCaptureLink(url));
        setGallery(true);
      })
      .catch(() => undefined);
    const urls = Linking.addEventListener("url", ({ url }) => {
      if (!isGalleryLink(url)) return;
      setCapture(parseCaptureLink(url));
      setGallery(true);
    });
    DevSettings.addMenuItem("Component Gallery", () => {
      setCapture(undefined);
      setGallery(true);
    });
    return () => {
      current = false;
      urls.remove();
    };
  }, []);

  return gallery ? <GalleryApp capture={capture} onClose={() => setGallery(false)} /> : <Sigo />;
}

const styles = StyleSheet.create({ root: { flex: 1 } });
