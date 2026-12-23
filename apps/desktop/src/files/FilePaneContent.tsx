import { type Accessor, Clipboard, computed, effect, signal, Text, View } from "nsh";
import { type FilePeekSliceVm, SigoFiles } from "sigo-native";

import { Icon } from "../ui/index.ts";
import { EMPTY_FILE_PEEK_SLICE, fileViewTabs, formatFileInfoFooter } from "./file-helpers.ts";
import { FileBody, type FileViewMode } from "./FileBody.tsx";
import { FileStatusStrip } from "./FileStatusStrip.tsx";
import { revealInFinder } from "./local-file-actions.ts";

export interface FilePaneContentProps {
  readonly paneId: string;
  /** Environment and core of the scene that holds this pane; the same path can exist on both. */
  readonly environmentId: Accessor<string>;
  readonly coreId: Accessor<string>;
  readonly filePath: Accessor<string>;
  readonly fixtureFile?: Accessor<FilePeekSliceVm>;
  readonly onRetry?: () => void;
}

/**
 * Native renderer for `PaneContent::File` panes inside `PaneChrome` (`FilePeek.dc.html`
 * `peek=pane`, `SIGO-1112` Entry Point #4).
 *
 * Replaces the empty terminal canvas / raw pane ID fallback when a pane carries a `filePath`.
 */
export function FilePaneContent(props: FilePaneContentProps) {
  const loadedAccessor = signal<Accessor<FilePeekSliceVm> | undefined>(undefined);
  /** The view the user chose; a file starts with its own first view. */
  const chosenMode = signal<FileViewMode | null>(null);
  const attempt = signal(0);

  effect(() => {
    if (props.fixtureFile) return;
    const path = props.filePath();
    const environmentId = props.environmentId();
    const coreId = props.coreId();
    attempt();
    loadedAccessor.set(undefined);
    chosenMode.set(null);
    if (!path) return;
    let active = true;
    let id: number | undefined;
    try {
      id = SigoFiles.openFilePane(environmentId, coreId, path);
      void SigoFiles.filePane(id)
        .then((slices) => {
          if (active) loadedAccessor.set(slices);
        })
        .catch(() => {
          // Non-fatal in standalone fixtures without a connected core.
        });
    } catch {
      // Non-fatal in standalone fixtures without a connected core.
    }
    return () => {
      active = false;
      if (id !== undefined) SigoFiles.closeFilePane(id);
    };
  });

  const file = computed<FilePeekSliceVm>(() => {
    if (props.fixtureFile) return props.fixtureFile();
    const current = loadedAccessor()?.();
    if (current) return current;
    const path = props.filePath();
    const parts = path.split("/");
    const name = parts[parts.length - 1] ?? path;
    return {
      ...EMPTY_FILE_PEEK_SLICE,
      open: true,
      source: "pane",
      path,
      resolvedPath: path,
      name,
      kind: "loading",
    };
  });

  const tabs = computed(() => fileViewTabs(file()));
  const viewMode = computed<FileViewMode>(
    () => chosenMode() ?? (file().isMarkdown ? "preview" : "file"),
  );

  return (
    <View
      testID={`file-pane-content-${props.paneId}`}
      role="region"
      accessibilityLabel={`${file().name || "File"} file pane`}
      class="flex-1 flex-col overflow-hidden bg-surface-pane"
    >
      {/* File pane sub-toolbar with diff counts and the views of the file */}
      <View class="h-[28px] shrink-0 px-3 flex-row items-center justify-between border-b border-line-hair">
        <View class="flex-row items-center gap-1.5 min-w-0">
          <Icon name="file-code" size="xs" tone="muted" />
          <Text class="text-(--text-label) text-fg-muted truncate select-none">
            {() => file().dir || file().path}
          </Text>
        </View>

        <View class="flex-row items-center gap-2 shrink-0">
          {tabs().length > 0 ? (
            <View class="flex-row items-center gap-1.5">
              {file().hasDiff ? (
                <>
                  <Text class="text-(--text-label) font-mono text-fg-diff-added select-none">
                    {`+${file().added}`}
                  </Text>
                  <Text class="text-(--text-label) font-mono text-fg-diff-removed select-none">
                    {`-${file().removed}`}
                  </Text>
                </>
              ) : null}
              <View
                role="tablist"
                accessibilityLabel="File view"
                class="h-[22px] p-0.5 flex-row items-center gap-0.5 rounded-(--radius-capsule) bg-fill-segment"
              >
                <Each of={tabs()} key={(tab) => tab.id}>
                  {(tab) => (
                    <View
                      testID={`file-pane-tab-${tab().id}-${props.paneId}`}
                      role="tab"
                      accessibilityLabel={tab().label}
                      class={
                        viewMode() === tab().id
                          ? "h-[18px] px-2 items-center justify-center rounded-(--radius-capsule) bg-fill-segment-on cursor-default select-none"
                          : "h-[18px] px-2 items-center justify-center rounded-(--radius-capsule) cursor-default select-none"
                      }
                      onPress={() => chosenMode.set(tab().id)}
                    >
                      <Text class="text-(--text-label) text-fg select-none">{tab().label}</Text>
                    </View>
                  )}
                </Each>
              </View>
            </View>
          ) : (
            <Text class="text-(--text-label) text-fg-subtle select-none">
              {() => formatFileInfoFooter(file())}
            </Text>
          )}
        </View>
      </View>

      <FileStatusStrip testID={`file-pane-status-strip-${props.paneId}`} file={file} />
      <Each of={[file().resolvedPath]} key={(path) => path}>
        {() => (
          <FileBody
            partTestID={(part) => `file-pane-${part}-${props.paneId}`}
            file={file}
            mode={viewMode}
            onRetry={() => (props.onRetry ? props.onRetry() : attempt.update((n) => n + 1))}
            onRevealInFinder={() => revealInFinder(file().resolvedPath)}
            onCopyPath={() => {
              void Clipboard.writeText(file().resolvedPath).catch(() => {
                // Non-fatal in headless tests.
              });
            }}
          />
        )}
      </Each>
    </View>
  );
}
