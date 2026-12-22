import { type Accessor, computed, effect, signal, Text, View } from "nsh";
import { DiffView } from "nsh/base";
import { type FilePeekSliceVm, SigoFiles } from "sigo-native";

import { Icon, Scroll } from "../ui/index.ts";
import { EMPTY_FILE_PEEK_SLICE, formatFileInfoFooter } from "./file-helpers.ts";
import { FileReadError } from "./FileReadError.tsx";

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
  const viewMode = signal<"file" | "diff">("file");
  const attempt = signal(0);

  effect(() => {
    if (props.fixtureFile) return;
    const path = props.filePath();
    const environmentId = props.environmentId();
    const coreId = props.coreId();
    attempt();
    loadedAccessor.set(undefined);
    if (!path) return;
    let active = true;
    void SigoFiles.readFileForPane(environmentId, coreId, path)
      .then((sig) => {
        if (active) {
          loadedAccessor.set(sig);
        }
      })
      .catch(() => {
        // Non-fatal in standalone fixtures without a connected core.
      });
    return () => {
      active = false;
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

  return (
    <View
      testID={`file-pane-content-${props.paneId}`}
      role="region"
      accessibilityLabel={`${file().name || "File"} file pane`}
      class="flex-1 flex-col overflow-hidden bg-surface-pane"
    >
      {/* File pane sub-toolbar with diff counts and File | Diff toggle */}
      <View class="h-[28px] shrink-0 px-3 flex-row items-center justify-between border-b border-line-hair">
        <View class="flex-row items-center gap-1.5 min-w-0">
          <Icon name="file-code" size="xs" tone="muted" />
          <Text class="text-(--text-label) text-fg-muted truncate select-none">
            {() => file().dir || file().path}
          </Text>
        </View>

        <View class="flex-row items-center gap-2 shrink-0">
          {() =>
            file().hasDiff ? (
              <View class="flex-row items-center gap-1.5">
                <Text class="text-(--text-label) font-mono text-fg-diff-added select-none">
                  {`+${file().added}`}
                </Text>
                <Text class="text-(--text-label) font-mono text-fg-diff-removed select-none">
                  {`-${file().removed}`}
                </Text>
                <View
                  role="tablist"
                  accessibilityLabel="File view"
                  class="h-[22px] p-0.5 flex-row items-center gap-0.5 rounded-(--radius-capsule) bg-fill-segment"
                >
                  <View
                    testID={`file-pane-tab-file-${props.paneId}`}
                    role="tab"
                    accessibilityLabel="File"
                    class={
                      viewMode() === "file"
                        ? "h-[18px] px-2 items-center justify-center rounded-(--radius-capsule) bg-fill-segment-on cursor-default select-none"
                        : "h-[18px] px-2 items-center justify-center rounded-(--radius-capsule) cursor-default select-none"
                    }
                    onPress={() => viewMode.set("file")}
                  >
                    <Text class="text-(--text-label) text-fg select-none">File</Text>
                  </View>
                  <View
                    testID={`file-pane-tab-diff-${props.paneId}`}
                    role="tab"
                    accessibilityLabel="Diff"
                    class={
                      viewMode() === "diff"
                        ? "h-[18px] px-2 items-center justify-center rounded-(--radius-capsule) bg-fill-segment-on cursor-default select-none"
                        : "h-[18px] px-2 items-center justify-center rounded-(--radius-capsule) cursor-default select-none"
                    }
                    onPress={() => viewMode.set("diff")}
                  >
                    <Text class="text-(--text-label) text-fg select-none">Diff</Text>
                  </View>
                </View>
              </View>
            ) : (
              <Text class="text-(--text-label) text-fg-subtle select-none">
                {() => formatFileInfoFooter(file())}
              </Text>
            )
          }
        </View>
      </View>

      {/* Body */}
      {() => {
        const current = file();
        if (viewMode() === "diff" && current.hasDiff) {
          return (
            <DiffView
              testID={`file-pane-diff-${props.paneId}`}
              patch={current.diffPatch}
              language={current.name}
              layout="unified"
              lineNumbers
              highlighting
              class="flex-1"
            />
          );
        }
        if (current.kind === "error") {
          return (
            <FileReadError
              testID={`file-pane-error-${props.paneId}`}
              detail={current.error ?? ""}
              onRetry={() => (props.onRetry ? props.onRetry() : attempt.update((n) => n + 1))}
            />
          );
        }
        const lines = current.content.length > 0 ? current.content.split("\n") : [];
        return (
          <Scroll testID={`file-pane-code-${props.paneId}`} class="flex-1 py-2">
            <View class="flex-col">
              <Each of={lines} key={(_, idx) => `fp-${idx}`}>
                {(line, idx) => (
                  <View class="flex-row items-start px-3 py-0.5">
                    <Text class="w-[38px] pr-3 text-right font-mono text-(--text-label) text-fg-subtle select-none shrink-0">
                      {`${idx() + 1}`}
                    </Text>
                    <Text class="flex-1 font-mono text-(--text-body-sm) text-fg">
                      {line().length > 0 ? line() : " "}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          </Scroll>
        );
      }}
    </View>
  );
}
