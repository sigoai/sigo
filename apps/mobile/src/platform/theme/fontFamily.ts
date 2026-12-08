/**
 * Monospace font family names (= keys registered via useFonts in fonts.ts; referenced verbatim in tailwind.config.js).
 * Sans uses the system font (iOS SF, Android Roboto) without registering a custom sans font.
 */
export const FONT_FAMILY = {
  mono: {
    400: "JetBrainsMono_400Regular",
    500: "JetBrainsMono_500Medium",
    600: "JetBrainsMono_600SemiBold",
    700: "JetBrainsMono_700Bold",
  },
} as const;
