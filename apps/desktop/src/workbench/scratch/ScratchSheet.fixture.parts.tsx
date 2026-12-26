import { Text, View } from "nsh";
import type { SidebarSpacesSliceVm } from "sigo-native";

import { makeFixtureSidebarSpaces } from "../../shell/fixture-snapshots.ts";
import { Icon } from "../../ui/index.ts";

export function makeFixtureSpaces(offline: boolean): SidebarSpacesSliceVm {
  const spaces = makeFixtureSidebarSpaces();
  if (!offline) return spaces;
  const computers = spaces.computers.map((computer) => {
    const next = { ...computer };
    return {
      ...next,
      status: "offline" as const,
      online: false,
      serviceOnline: false,
      statusMessage: "Computer offline",
    };
  });
  return { ...spaces, computers };
}

export function FixturePane(props: {
  readonly title: string;
  readonly meta: string;
  readonly lines: readonly string[];
}) {
  return (
    <View class="flex-1 min-w-0 flex-col rounded-(--radius-card) corner-squircle bg-surface-pane overflow-hidden">
      <View class="h-[36px] shrink-0 flex-row items-center gap-2 px-3 border-b border-line-hair">
        <Icon name="terminal" size="sm" tone="muted" />
        <Text class="text-(--text-body) font-semibold text-fg select-none">{props.title}</Text>
        <Text class="text-(--text-body-sm) text-fg-muted select-none truncate">{props.meta}</Text>
      </View>
      <View class="flex-1 min-h-0 flex-col gap-1 px-4 py-3 overflow-hidden">
        <Each of={props.lines} key={(line) => `${props.title}:${line}`}>
          {(line) => (
            <Text class="text-(--text-body-sm) font-mono text-fg-muted select-none truncate">
              {line()}
            </Text>
          )}
        </Each>
      </View>
    </View>
  );
}

export function FixtureStage() {
  return (
    <View class="relative flex-1 flex-row gap-1.5 p-1.5 pt-0 bg-surface-ground">
      <FixturePane
        title="SIGO-13 wrap-up"
        meta="claude · sigo-13 · feat/sigo-13"
        lines={[
          "SIGO-22 merged into the integration branch 5a993123.",
          "Standards and Spec reviews running in parallel.",
          "",
          "pnpm check",
          "  lint ok   types ok   boundaries ok",
          "  tests 412 passed · 0 failed",
          "",
          "Read docs/agents/acceptance.md",
        ]}
      />
      <View class="w-[34%] flex-col gap-1.5">
        <FixturePane
          title="zsh"
          meta="sigo-13"
          lines={[
            "sigo git:(feat/sigo-13) gst",
            "On branch feat/sigo-13-component-library",
            "nothing to commit, working tree clean",
            "sigo git:(feat/sigo-13) git log --oneline -3",
            "5a993123 Merge SIGO-22 into integration",
            "5d1375e7 feat(design-system): audit",
          ]}
        />
        <View class="flex-1" />
      </View>
    </View>
  );
}
