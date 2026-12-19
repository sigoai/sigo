import { type Accessor, type InputRef, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { SigoLayout } from "sigo-native";

import { popupMenu, toast } from "../../ui/index.ts";
import {
  buildSpaceContextMenuEntries,
  isRemoteVersionConflict,
  resolveSpaceInitial,
} from "./tab-bar-model.ts";

export interface CollapsedSpaceChipProps {
  readonly spaceId: Accessor<string>;
  readonly spaceName: Accessor<string>;
  /** Optional override for renaming the Space (used by fixtures and tests). */
  readonly onRenameSpace?: (spaceId: string, nextName: string) => Promise<void> | void;
  /** Skips OS popup in deterministic headless tests while still recording the menu probe model. */
  readonly skipNativePopup?: boolean;
}

/**
 * Leading collapsed-sidebar Space identity chip in the 44px titlebar (`DeskShell.dc.html`,
 * `SIGO-1107`). Displays a 20x20 letter tile and the current Space name, and opens a native
 * macOS `NSMenu` on right-click to rename the Space inline.
 */
export function CollapsedSpaceChip(props: CollapsedSpaceChipProps) {
  const renaming = signal(false);
  const draftName = signal("");
  const inputRef = signal<InputRef | null>(null);

  const beginRename = () => {
    draftName.set(props.spaceName());
    renaming.set(true);
    queueMicrotask(() => {
      const input = inputRef();
      input?.focus();
      input?.selectAll();
    });
  };

  const cancelRename = () => {
    renaming.set(false);
  };

  const commitRename = async () => {
    if (!renaming()) return;
    const trimmed = draftName().trim();
    const currentName = props.spaceName().trim();
    renaming.set(false);
    if (trimmed.length === 0 || trimmed === currentName) return;

    const spaceId = props.spaceId();
    try {
      if (props.onRenameSpace) {
        await props.onRenameSpace(spaceId, trimmed);
      } else {
        await SigoLayout.dispatch(
          JSON.stringify({
            type: "renameSpace",
            ...(spaceId ? { spaceId } : {}),
            name: trimmed,
          }),
        );
      }
    } catch (error: unknown) {
      if (isRemoteVersionConflict(error)) {
        toast({
          tone: "attention",
          title: "Space rename cancelled",
          description: "The layout changed remotely. Try renaming again.",
        });
      }
    }
  };

  const openContextMenu = (at?: { x: number; y: number }) => {
    const entries = buildSpaceContextMenuEntries({
      onRenameSpace: beginRename,
    });
    void popupMenu(entries, {
      menuId: "collapsed-space-context",
      ...(at ? { at } : {}),
      ...(props.skipNativePopup ? { skipNativePopup: true } : {}),
    });
  };

  return (
    <View
      testID="desk-titlebar-collapsed-space"
      role="button"
      accessibilityLabel={`Current space ${props.spaceName() || "Space"}`}
      class="h-[32px] max-w-[180px] flex-row items-center gap-2 px-1.5 rounded-(--radius-row) corner-squircle cursor-default select-none hover:bg-fill-hover"
      onContextMenu={(event) => {
        openContextMenu(event.pagePosition);
      }}
    >
      <View
        testID="desk-titlebar-space-tile"
        class="w-[20px] h-[20px] shrink-0 items-center justify-center bg-fill-regular rounded-(--radius-inner)"
      >
        <Text class="text-(--text-caption) font-bold text-fg-muted select-none">
          {() => resolveSpaceInitial(props.spaceName())}
        </Text>
      </View>

      {() =>
        renaming() ? (
          <Input
            ref={(el) => {
              inputRef.set(el);
            }}
            testID="desk-titlebar-space-rename-input"
            accessibilityLabel="Rename space"
            value={draftName()}
            class="w-[120px] h-[24px] px-1.5 bg-surface-card border border-line-focus rounded-(--radius-inner) text-(--text-body) font-medium text-fg"
            onChange={(event) => {
              draftName.set(event.value);
            }}
            onSubmit={() => {
              void commitRename();
            }}
            onBlur={() => {
              cancelRename();
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                cancelRename();
              }
            }}
          />
        ) : (
          <Text
            testID="desk-titlebar-space-name"
            class="text-(--text-body-lg) font-semibold text-fg select-none truncate"
          >
            {() => props.spaceName() || "Space"}
          </Text>
        )
      }
    </View>
  );
}
