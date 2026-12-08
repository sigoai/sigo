// NativeWind v4 + Tailwind v3. Colors / radii / font sizes / spacing all come from generated outputs in packages/design-tokens:
// here className tokens only point to CSS variables whose values are applied to the root View by ThemeProvider's vars().
const plugin = require("tailwindcss/plugin");

const MONO = "JetBrainsMono";

// Type scale is projected per OS (iOS = Apple text styles, Android = M3 type scale). NativeWind runs Tailwind
// once per platform and passes the platform name via the NATIVEWIND_OS environment variable.
const PLATFORM = process.env.NATIVEWIND_OS === "android" ? "android" : "ios";

// Sans uses the system font (SF on iOS, Roboto on Android), so weight classes only set fontWeight.
// RN custom fonts require naming each weight as a separate fontFamily, so monospace utilities set fontFamily explicitly per weight.
// oxlint-disable-next-line typescript/unbound-method -- addUtilities is a pre-bound callback passed by the Tailwind plugin API.
const sigoTypography = plugin(({ addUtilities }) => {
  addUtilities({
    ".font-mono": { fontFamily: `${MONO}_400Regular`, fontWeight: "400" },
    ".font-mono-medium": { fontFamily: `${MONO}_500Medium`, fontWeight: "500" },
    ".font-mono-semibold": { fontFamily: `${MONO}_600SemiBold`, fontWeight: "600" },
    ".font-mono-bold": { fontFamily: `${MONO}_700Bold`, fontWeight: "700" },
  });
});

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./index.js", "./src/**/*.{js,jsx,ts,tsx}"],
  presets: [require("nativewind/preset")],
  plugins: [sigoTypography],
  // NativeWind's animate-* / transition-* are JS-driven on mobile and do not cancel on unmount; animations here use
  // Reanimated 4 native CSS animations (see ui/primitives/skeleton), so disable these core plugins.
  corePlugins: {
    animation: false,
    transitionProperty: false,
    transitionDuration: false,
    transitionTimingFunction: false,
    transitionDelay: false,
  },
  theme: {
    borderRadius: require("./src/platform/theme/borderRadius.generated.js"),
    fontSize: require("./src/platform/theme/fontSize.generated.js")[PLATFORM],
    extend: {
      fontFamily: {
        mono: [`${MONO}_400Regular`],
      },
      colors: require("./src/platform/theme/colors.generated.js"),
      spacing: require("./src/platform/theme/spacing.generated.js"),
    },
  },
};
