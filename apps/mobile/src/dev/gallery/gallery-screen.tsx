// Mobile Gallery: every UI component x every state with Dark/Light theme switching. Mounted only in dev builds (see index.js).
// Theme switching uses `Appearance.setColorScheme` so ThemeProvider CSS variables update alongside SwiftUI/native controls,
// matching device system appearance changes; restored to follow system when leaving Gallery.
import { Component, useEffect, useState, type ReactNode } from "react";
import { Appearance, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { nativeColorSchemeFor } from "../../platform/theme/themePreference.ts";
import { appearancePreferenceStore } from "../../storage/preferences-storage.ts";
import { IconButton, PillTabs, Segmented } from "../../ui/index.ts";
import { chatEntries } from "./entries/chat.tsx";
import { botFeatureEntries } from "./entries/feature-bots.tsx";
import { settingsFeatureEntries } from "./entries/feature-settings.tsx";
import { spacesSheetGalleryEntry } from "./entries/feature-spaces.tsx";
import { infraEntries } from "./entries/infra.tsx";
import { patternFeedbackEntries } from "./entries/patterns-feedback.tsx";
import { patternNavigationEntries } from "./entries/patterns-navigation.tsx";
import { primitiveControlEntries } from "./entries/primitives-controls.tsx";
import { primitiveDisplayEntries } from "./entries/primitives-display.tsx";
import { primitiveMarkEntries } from "./entries/primitives-marks.tsx";
import type { GalleryEntry, GalleryGroup, GalleryState } from "./gallery-types.ts";

/** Marker used for production bundle verification: `scripts/check-bundle.mjs` asserts it is absent from release bundles. */
export const GALLERY_SCREEN_TEST_ID = "sigo-dev-gallery-screen";

export const GALLERY_GROUPS: readonly GalleryGroup[] = [
  { key: "controls", label: "Primitives · Controls", entries: primitiveControlEntries },
  {
    key: "display",
    label: "Primitives · Display",
    entries: [...primitiveDisplayEntries, ...primitiveMarkEntries],
  },
  { key: "navigation", label: "Patterns · Navigation", entries: patternNavigationEntries },
  { key: "feedback", label: "Patterns · Feedback", entries: patternFeedbackEntries },
  { key: "chat", label: "Chat", entries: chatEntries },
  {
    key: "bots",
    label: "Bots · Models",
    entries: [...botFeatureEntries, spacesSheetGalleryEntry],
  },
  { key: "settings", label: "Settings", entries: settingsFeatureEntries },
  { key: "infra", label: "Infra", entries: infraEntries },
];

type Scheme = "dark" | "light";

const SCHEME_OPTIONS = [
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
] as const;

/** Renders an error inline when a single state throws so one component does not crash the whole screen; dev builds still show the redbox. */
export class StateBoundary extends Component<
  { readonly id: string; readonly children: ReactNode },
  { readonly error: string | null }
> {
  override state: { readonly error: string | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) };
  }

  override render() {
    if (this.state.error === null) return this.props.children;
    return (
      <Text testID={`gallery-error-${this.props.id}`} className="text-caption text-danger">
        {`Render failed: ${this.state.error}`}
      </Text>
    );
  }
}

function StateBlock({ entry, state }: { entry: GalleryEntry; state: GalleryState }) {
  const id = `${entry.component}-${state.label}`;
  return (
    <View className="gap-2">
      <Text className="text-caption text-fg-subtle">{state.label}</Text>
      <View className="rounded-card border border-line-hair p-3">
        <StateBoundary id={id}>{state.render()}</StateBoundary>
      </View>
    </View>
  );
}

function EntryBlock({ entry }: { entry: GalleryEntry }) {
  return (
    <View testID={`gallery-entry-${entry.component}`} className="gap-3 px-4 py-4">
      <Text accessibilityRole="header" className="text-title font-semibold text-fg">
        {entry.component}
      </Text>
      {entry.states.map((state) => (
        <StateBlock key={state.label} entry={entry} state={state} />
      ))}
    </View>
  );
}

export function GalleryScreen({ onClose }: { readonly onClose: () => void }) {
  const [groupKey, setGroupKey] = useState("controls");
  const [scheme, setScheme] = useState<Scheme>(
    Appearance.getColorScheme() === "light" ? "light" : "dark",
  );
  const group = GALLERY_GROUPS.find((candidate) => candidate.key === groupKey) ?? GALLERY_GROUPS[0];

  useEffect(() => {
    Appearance.setColorScheme(scheme);
  }, [scheme]);
  useEffect(
    () => () =>
      Appearance.setColorScheme(nativeColorSchemeFor(appearancePreferenceStore.getState())),
    [],
  );

  return (
    <SafeAreaView testID={GALLERY_SCREEN_TEST_ID} edges={["top"]} style={styles.fill}>
      <View className="gap-3 border-b border-line-hair px-4 pb-3">
        <View className="flex-row items-center justify-between">
          <Text className="text-headline font-semibold text-fg">Component Gallery</Text>
          <IconButton name="close" accessibilityLabel="Close Gallery" onPress={onClose} />
        </View>
        <Segmented
          options={SCHEME_OPTIONS}
          value={scheme}
          onChange={setScheme}
          testID="gallery-scheme"
        />
        <PillTabs
          options={GALLERY_GROUPS.map(({ key, label }) => ({ value: key, label }))}
          value={groupKey}
          onChange={setGroupKey}
          scrollable
          testID="gallery-groups"
        />
      </View>
      <ScrollView key={group?.key} contentContainerClassName="pb-16">
        {group?.entries.map((entry) => (
          <EntryBlock key={entry.component} entry={entry} />
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
