import { type Accessor, Text, View } from "nsh";
import { type SidebarSpacesSliceVm, SigoLayout } from "sigo-native";

import { IconButton } from "../ui/index.ts";
import type { RightRailPresentation } from "./narrow-window.ts";
import type { DeskShellRightRailSlot } from "./slots.ts";

export function DefaultSidebarSpaces(props: { readonly spaces: Accessor<SidebarSpacesSliceVm> }) {
  return (
    <View testID="workbench-spaces-section" class="flex-col gap-1.5 px-1">
      <View class="h-[24px] px-2 flex-row items-center justify-between">
        <Text class="text-(--text-label) font-semibold text-fg-subtle select-none">Spaces</Text>
        <IconButton
          testID="workbench-new-space"
          icon="plus"
          size="sm"
          variant="ghost"
          accessibilityLabel="New Space"
          onPress={() => {
            void SigoLayout.dispatch(JSON.stringify({ type: "createSpace" })).catch(() => {
              // Non-fatal when local core is not connected.
            });
          }}
        />
      </View>
      <View testID="workbench-spaces-list" class="flex-col gap-1">
        <Each of={props.spaces().computers} key={(computer) => computer.environmentId}>
          {(computer) => (
            <View class="flex-col gap-0.5">
              <Text class="px-2 py-0.5 text-(--text-label) text-fg-subtle select-none">
                {() => computer().name}
              </Text>
              <Each of={computer().spaces} key={(space) => space.spaceId}>
                {(space) => (
                  <View
                    testID={`workbench-space-${space().spaceId}`}
                    role="button"
                    accessibilityLabel={space().displayName}
                    class={
                      space().active
                        ? "h-[30px] px-2 flex-row items-center justify-between bg-fill-selected rounded-(--radius-row) corner-squircle cursor-default select-none"
                        : "h-[30px] px-2 flex-row items-center justify-between hover:bg-fill-hover rounded-(--radius-row) corner-squircle cursor-default select-none"
                    }
                    onPress={() => {
                      void SigoLayout.dispatch(
                        JSON.stringify({ type: "selectSpace", spaceId: space().spaceId }),
                      ).catch(() => {
                        // Non-fatal when local core is not connected.
                      });
                    }}
                  >
                    <Text class="text-(--text-body-sm) text-fg select-none truncate">
                      {() => space().displayName}
                    </Text>
                    <Text class="text-(--text-label) text-fg-subtle select-none">
                      {() => `${space().tabCount}`}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          )}
        </Each>
      </View>
    </View>
  );
}

export interface DeskRightRailHostProps {
  readonly mode: Accessor<RightRailPresentation>;
  readonly inlineWidth: Accessor<number>;
  readonly overlayWidth: Accessor<number>;
  readonly onClose: () => void;
  readonly slot?: DeskShellRightRailSlot;
}

export function DeskRightRailHost(props: DeskRightRailHostProps) {
  return (
    <>
      {() => {
        const mode = props.mode();
        if (mode === "closed") return null;
        if (mode === "inline") {
          return (
            <View
              testID="desk-right-rail-inline"
              role="region"
              accessibilityLabel="Files sidebar"
              class="h-full shrink-0 bg-surface-ground overflow-hidden pt-[44px]"
              style={{ width: props.inlineWidth() }}
            >
              {props.slot?.content ? (
                props.slot.content({
                  mode: () => "inline",
                  onClose: props.onClose,
                })
              ) : (
                <View class="flex-1 items-center justify-center p-4">
                  <Text class="text-(--text-body-sm) text-fg-muted select-none">Files</Text>
                </View>
              )}
            </View>
          );
        }
        return (
          <View
            testID="desk-right-rail-overlay"
            class="absolute inset-0 top-[44px] z-30 flex-row justify-end"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                props.onClose();
              }
            }}
          >
            <View
              testID="desk-right-rail-scrim"
              role="button"
              accessibilityLabel="Close Files sidebar"
              class="flex-1 bg-fill-scrim"
              onPress={props.onClose}
            />
            <View
              role="region"
              accessibilityLabel="Files sidebar"
              class="h-full bg-surface-ground overflow-hidden"
              style={{ width: props.overlayWidth() }}
            >
              {props.slot?.content ? (
                props.slot.content({
                  mode: () => "overlay",
                  onClose: props.onClose,
                })
              ) : (
                <View class="flex-1 items-center justify-center p-4">
                  <Text class="text-(--text-body-sm) text-fg-muted select-none">Files</Text>
                </View>
              )}
            </View>
          </View>
        );
      }}
    </>
  );
}
