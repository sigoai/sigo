import { type Accessor, computed, Text, View } from "nsh";

import { Button } from "../ui/index.ts";

export type EmptyWorkKind = "noTerminals" | "noCore";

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
  const heading = computed(() =>
    resolvedKind() === "noCore" ? "herdr-core not found" : "No terminals yet",
  );
  const body = computed(() =>
    resolvedKind() === "noCore"
      ? "Sigo looks for the default core at ~/.local/state/herdr/core.sock. Start herdr-core, or choose another core in Settings."
      : "Terminals run on this computer and keep running when you close Sigo.",
  );

  return (
    <View
      testID="desk-state-empty-work"
      role="region"
      accessibilityLabel={heading()}
      class="flex-1 items-center justify-center p-6 bg-surface-pane rounded-(--radius-card) corner-squircle"
    >
      <View class="max-w-[420px] flex-col gap-3 p-6">
        <Text
          testID="desk-state-empty-work-heading"
          class="text-(--text-title) font-semibold text-fg"
        >
          {heading}
        </Text>
        <Text testID="desk-state-empty-work-body" class="text-(--text-body) text-fg-muted">
          {body}
        </Text>
        <View class="flex-row items-center gap-2 pt-1">
          {() =>
            resolvedKind() === "noCore" ? (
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
            )
          }
        </View>
      </View>
    </View>
  );
}
