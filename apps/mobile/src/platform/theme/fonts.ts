// Only register monospace JetBrains Mono 400-700; sans uses the system font.
// Load failures do not block startup: fonts are purely decorative and fall back to system fonts.
import JetBrainsMono_400Regular from "@expo-google-fonts/jetbrains-mono/400Regular/JetBrainsMono_400Regular.ttf";
import JetBrainsMono_500Medium from "@expo-google-fonts/jetbrains-mono/500Medium/JetBrainsMono_500Medium.ttf";
import JetBrainsMono_600SemiBold from "@expo-google-fonts/jetbrains-mono/600SemiBold/JetBrainsMono_600SemiBold.ttf";
import JetBrainsMono_700Bold from "@expo-google-fonts/jetbrains-mono/700Bold/JetBrainsMono_700Bold.ttf";
import { useFonts } from "expo-font";

import { FONT_FAMILY } from "./fontFamily.ts";

export function useAppFonts(): boolean {
  const [loaded, error] = useFonts({
    [FONT_FAMILY.mono[400]]: JetBrainsMono_400Regular,
    [FONT_FAMILY.mono[500]]: JetBrainsMono_500Medium,
    [FONT_FAMILY.mono[600]]: JetBrainsMono_600SemiBold,
    [FONT_FAMILY.mono[700]]: JetBrainsMono_700Bold,
  });
  return loaded || error !== null;
}
