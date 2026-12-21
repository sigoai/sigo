import { type Accessor, computed, Text, View } from "nsh";

import { Button } from "../ui/index.ts";

export type EmptyWorkKind = "loading" | "noTerminals" | "noCore";

const emptyWorkCopy = {
  loading: {
    heading: "Loading terminals",
    body: "Connecting to this computer and loading its workbench.",
  },
  noTerminals: {
    heading: "No terminals yet",
    body: "Terminals run on this computer and keep running when you close Sigo.",
  },
  noCore: {
    heading: "herdr-core not found",
    body: "Start herdr-core, or choose another core in Settings.",
  },
} satisfies Record<EmptyWorkKind, { readonly heading: string; readonly body: string }>;

export interface DeskStateEmptyWorkViewProps {
  readonly kind: EmptyWorkKind | Accessor<EmptyWorkKind>;
  readonly onNewTerminal?: () => void;
  readonly onFindAgain?: () => void;
  readonly onOpenSettings?: () => void;
}

/**
 * Empty workbench Main Stage surface (`DeskStateEmptyWork.dc.html`, `DP-012`, `DP-013`, SIGO-1104).
 *
 * Always renders inside the persistent `DeskShell` Main Stage while the 44px TitleBar and
 * 264px Sidebar remain mounted and interactive.
 */
export function DeskStateEmptyWorkView(props: DeskStateEmptyWorkViewProps) {
  const resolvedKind = computed<EmptyWorkKind>(() =>
    typeof props.kind === "function" ? props.kind() : props.kind,
  );
  const copy = computed(() => emptyWorkCopy[resolvedKind()]);

  return (
    <View
      testID="desk-state-empty-work"
      role="region"
      accessibilityLabel={copy().heading}
      class="flex-1 items-center justify-center p-6 bg-surface-pane rounded-(--radius-card) corner-squircle"
    >
      <View class="max-w-[420px] flex-col gap-3 p-6">
        <Text
          testID="desk-state-empty-work-heading"
          class="text-(--text-title) font-semibold text-fg"
        >
          {() => copy().heading}
        </Text>
        <Text testID="desk-state-empty-work-body" class="text-(--text-body) text-fg-muted">
          {() => copy().body}
        </Text>
        <View class="flex-row items-center gap-2 pt-1">
          {() => {
            const kind = resolvedKind();
            if (kind === "loading") return null;
            return kind === "noCore" ? (
              <>
                <Button
                  testID="empty-work-find-again"
                  variant="primary"
                  label="Find again"
                  accessibilityLabel="Find local core again"
                  {...(props.onFindAgain ? { onPress: props.onFindAgain } : {})}
                />
                <Button
                  testID="empty-work-choose-core"
                  variant="secondary"
                  label="Choose core in Settings"
                  accessibilityLabel="Choose core in Settings"
                  {...(props.onOpenSettings ? { onPress: props.onOpenSettings } : {})}
                />
              </>
            ) : (
              <Button
                testID="empty-work-new-terminal"
                variant="primary"
                icon="terminal"
                label="New terminal"
                accessibilityLabel="New terminal"
                {...(props.onNewTerminal ? { onPress: props.onNewTerminal } : {})}
              />
            );
          }}
        </View>
      </View>
    </View>
  );
}
