import { DarkTheme, DefaultTheme, ThemeProvider, usePathname, useRouter } from "expo-router";
import { NativeTabs } from "expo-router/native-tabs";
import { useEffect } from "react";
import { Platform } from "react-native";

import { useResolvedTheme } from "../../../../platform/theme/themeState.ts";
import { useThemeColors } from "../../../../platform/theme/useThemeColors.ts";
import { tabLocation, useHomeTabContext } from "../homeTabContext.ts";
import { badgeText, tabAccessibilityLabel } from "../tabBarProps.ts";

// Framework route entry must be a default export; business state and content are supplied by HomeTabs.
export default function HomeTabLayout() {
  const { items, selected, onSelect, hidden } = useHomeTabContext();
  const colors = useThemeColors();
  const theme = useResolvedTheme();
  const router = useRouter();
  const pathname = usePathname();

  // Keep native navigation in sync when push notifications, terminal back navigation, or a link switches tabs from the shell.
  useEffect(() => {
    const target = tabLocation(selected);
    if (pathname !== target) router.navigate(target);
  }, [selected, pathname, router]);

  return (
    <ThemeProvider value={theme === "dark" ? DarkTheme : DefaultTheme}>
      <NativeTabs
        tintColor={colors.fg}
        {...(Platform.OS === "android" && {
          backgroundColor: colors.surfaceCard,
          indicatorColor: colors.accentDim,
          iconColor: { default: colors.fgMuted, selected: colors.fg },
          labelStyle: {
            default: { color: colors.fgMuted, fontWeight: "500" },
            selected: { color: colors.fg, fontWeight: "600" },
          },
          badgeBackgroundColor: colors.statusAttention,
          badgeTextColor: colors.fgOnDanger,
        })}
        hidden={hidden ?? false}
        minimizeBehavior="never"
        disableTransparentOnScrollEdge
        backBehavior="none"
      >
        {items.map((item) => (
          <NativeTabs.Trigger
            key={item.key}
            name={item.key === "inbox" ? "index" : item.key}
            testID={`tab-${item.key}`}
            accessibilityLabel={tabAccessibilityLabel(item)}
            {...(item.role && { role: item.role })}
            disableAutomaticContentInsets={Platform.OS === "ios"}
            // Pop-to-root and scroll-to-top on re-tap stay enabled (decision 0126): each tab root is a native stack
            // whose first ScrollView uses automatic content insets.
            listeners={{ tabPress: () => onSelect(item.key) }}
          >
            <NativeTabs.Trigger.Icon {...item.icon} />
            <NativeTabs.Trigger.Label>{item.label}</NativeTabs.Trigger.Label>
            {(item.badge ?? 0) > 0 && (
              <NativeTabs.Trigger.Badge>{badgeText(item.badge ?? 0)}</NativeTabs.Trigger.Badge>
            )}
          </NativeTabs.Trigger>
        ))}
      </NativeTabs>
    </ThemeProvider>
  );
}
