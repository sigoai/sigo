import { type Accessor, computed, Text, View } from "nsh";

import { Button } from "../ui/index.ts";

export type EmptyWorkKind = "loading" | "noCore";

const emptyWorkCopy = {
  loading: {
    heading: "Loading terminals",
    body: "Connecting to this computer and loading its workbench.",
  },
  noCore: {
    heading: "herdr-core not found",
    body: "Start herdr-core, or choose another core in Settings.",
  },
} satisfies Record<EmptyWorkKind, { readonly heading: string; readonly body: string }>;

export interface DeskStateEmptyWorkViewProps {
  readonly kind: EmptyWorkKind | Accessor<EmptyWorkKind>;
  readonly onFindAgain?: () => void;
  readonly onOpenSettings?: () => void;
}

/**
 * Empty workbench Main Stage surface (`DeskStateEmptyWork.dc.html`, `DP-012`, `DP-013`, SIGO-1104).
 *
 * One card in the Main Stage; the sidebar stays mounted and usable. With a core and no terminals,
 * Home is shown instead (decision 0169).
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
      class="flex-1 items-center justify-center p-8 bg-surface-pane"
    >
      <View class="w-full max-w-[420px] flex-col items-center gap-1.5">
        <Text
          testID="desk-state-empty-work-heading"
          class="text-(--text-body-lg) font-semibold text-fg"
        >
          {() => copy().heading}
        </Text>
        <Text
          testID="desk-state-empty-work-body"
          class="text-(--text-body) text-fg-muted text-center"
        >
          {() => copy().body}
        </Text>
        <View class="flex-row items-center gap-2 pt-3.5">
          {() =>
            resolvedKind() === "noCore" ? (
              <>
                <Button
                  testID="empty-work-find-again"
                  variant="primary"
                  size="sm"
                  label="Find again"
                  accessibilityLabel="Find local core again"
                  {...(props.onFindAgain ? { onPress: props.onFindAgain } : {})}
                />
                <Button
                  testID="empty-work-choose-core"
                  variant="secondary"
                  size="sm"
                  label="Choose core in Settings"
                  accessibilityLabel="Choose core in Settings"
                  {...(props.onOpenSettings ? { onPress: props.onOpenSettings } : {})}
                />
              </>
            ) : null
          }
        </View>
      </View>
    </View>
  );
}
