import { signal, Text, View } from "nsh";
import type { CoreLogEntryVm } from "sigo-native";

import { Button, Dialog, IconButton, Scroll, SettingsLoading } from "../ui/index.ts";
import { formatCoreLogEntry, formatCoreLogTime } from "./core-log-format.ts";

/** Reads the connection log, oldest entry first. */
export type LoadCoreLog = () => Promise<readonly CoreLogEntryVm[]>;

type LogState =
  | { readonly status: "loading" }
  | { readonly status: "failed" }
  | { readonly status: "ready"; readonly entries: readonly CoreLogEntryVm[] };

/** The connection log of the local core, computer connection, and Terminal Host. Mount it to read. */
export function CoreLogDialog(props: {
  readonly onLoad: LoadCoreLog;
  readonly onClose: () => void;
}) {
  const state = signal<LogState>({ status: "loading" });

  async function read() {
    try {
      const entries = await props.onLoad();
      state.set({ status: "ready", entries: entries.toReversed() });
    } catch {
      state.set({ status: "failed" });
    }
  }

  function retry() {
    state.set({ status: "loading" });
    void read();
  }

  void read();

  return (
    <Dialog
      open
      overMain
      size="reading"
      animation="fade"
      closeOnEscape
      closeOnBackdropPress
      accessibilityLabel="Connection log"
      testID="desktop-core-log-dialog"
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
    >
      <View class="flex-col gap-4">
        <View class="flex-row items-start gap-4">
          <View class="flex-1 flex-col gap-1">
            <Text role="header" class="text-[17px] leading-[24px] font-semibold text-fg">
              Connection log
            </Text>
            <Text class="text-(--text-body) leading-[20px] text-fg-muted">
              What the connections of this computer reported, newest first.
            </Text>
          </View>
          <IconButton icon="x" accessibilityLabel="Close" onPress={() => props.onClose()} />
        </View>
        {() => {
          const current = state();
          if (current.status === "loading") {
            return (
              <SettingsLoading label="Reading connection log" testID="desktop-core-log-loading" />
            );
          }
          if (current.status === "failed") {
            return (
              <View role="alert" class="flex-row items-center gap-3">
                <Text class="text-(--text-body) text-fg-muted">Could not read connection log.</Text>
                <Button size="sm" label="Try again" onPress={retry} />
              </View>
            );
          }
          if (current.entries.length === 0) {
            return <Text class="text-(--text-body) text-fg-muted">No entries yet.</Text>;
          }
          return (
            <Scroll class="max-h-[320px] -mr-6" contentClass="pr-6 flex-col gap-1.5">
              <View
                role="list"
                accessibilityLabel="Connection entries"
                testID="desktop-core-log-entries"
                class="flex-col gap-1.5"
              >
                {current.entries.map((entry, index) => (
                  <View testID={`desktop-core-log-entry-${index}`} class="flex-row gap-2.5">
                    <Text class="shrink-0 font-mono text-(--text-body-sm) leading-[18px] text-fg-muted">
                      {formatCoreLogTime(entry.atMs)}
                    </Text>
                    <Text class="flex-1 font-mono text-(--text-body-sm) leading-[18px] text-fg">
                      {formatCoreLogEntry(entry)}
                    </Text>
                  </View>
                ))}
              </View>
            </Scroll>
          );
        }}
      </View>
    </Dialog>
  );
}
