import type { FilesFileDiffReply } from "@sigo/files/client";
import type { FilesChangesSnapshot, FilesRootInfo } from "@sigo/files/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { FlatList, Pressable, ScrollView, Text, View } from "react-native";

import type { EnvironmentConnection } from "./environment/connection.ts";
import { useEnvironmentProjection } from "./environment/environment-projection.ts";
import { relayConnectionFor } from "./environment/relay.ts";
import { filesClientFor } from "./files-channel.ts";
import type { MobileChangesDetail } from "./mobile-navigation.ts";
import { useThemeColors } from "./platform/theme/useThemeColors.ts";
import { Button, EmptyState, Icon, Spinner, Tag } from "./ui/index.ts";

interface ChangesState {
  readonly root?: FilesRootInfo;
  readonly snapshot?: FilesChangesSnapshot;
  readonly failed?: boolean;
}

export function useTerminalChanges(
  environment: EnvironmentConnection,
  reference: TerminalReference,
  cwd: string | undefined,
  enabled: boolean,
  retry = 0,
): ChangesState {
  const [result, setResult] = useState<{
    environment: EnvironmentConnection;
    reference: TerminalReference;
    cwd: string | undefined;
    retry: number;
    state: ChangesState;
  }>();
  useEffect(() => {
    if (!enabled) return;
    const client = filesClientFor(environment);
    const controller = new AbortController();
    const { signal } = controller;
    let unwatch: (() => void) | undefined;
    function publish(state: ChangesState) {
      if (!signal.aborted) setResult({ environment, reference, cwd, retry, state });
    }
    const deadline = setTimeout(() => {
      publish({ failed: true });
      controller.abort();
      unwatch?.();
      unwatch = undefined;
    }, 15_000);
    async function subscribe() {
      try {
        const root = await client.openRoot(reference, { signal });
        if (signal.aborted) return;
        publish({ root });
        if (root.kind !== "git") {
          clearTimeout(deadline);
          return;
        }
        const stop = await client.watchChanges(
          root.handle,
          (snapshot) => {
            clearTimeout(deadline);
            publish({ root, snapshot });
          },
          { signal },
        );
        if (signal.aborted) stop();
        else unwatch = stop;
      } catch {
        clearTimeout(deadline);
        publish({ failed: true });
      }
    }
    void subscribe();
    return () => {
      clearTimeout(deadline);
      controller.abort();
      unwatch?.();
    };
  }, [environment, reference, cwd, enabled, retry]);
  return enabled &&
    result?.environment === environment &&
    result.reference === reference &&
    result.cwd === cwd &&
    result.retry === retry
    ? result.state
    : {};
}

export function TerminalChangesScreen({
  entry,
  active,
  onFile,
}: {
  readonly entry: MobileChangesDetail;
  readonly active: boolean;
  readonly onFile: (path: string) => void;
}) {
  const environment = relayConnectionFor(entry.link.service, entry.link.environmentId);
  const colors = useThemeColors();
  const { state: connection, retry: retryConnection } = useEnvironmentProjection(
    environment,
    active,
  );
  const offline = connection.disconnectedAt !== undefined || connection.phase === "failed";
  const [retry, setRetry] = useState(0);
  const { root, snapshot, failed } = useTerminalChanges(
    environment,
    entry.link.reference,
    undefined,
    active && !offline,
    retry,
  );
  const path = entry.path;
  const diff = useQuery({
    queryKey: ["terminal-diff", entry.link.href, root?.handle, path, retry],
    queryFn: ({ signal }) => {
      if (root === undefined || path === undefined) throw new Error("Missing diff target");
      return filesClientFor(environment).readDiff(root.handle, path, { signal });
    },
    enabled: active && !offline && root?.kind === "git" && path !== undefined,
    retry: false,
    gcTime: 0,
  });

  function retryChanges() {
    if (offline) retryConnection();
    setRetry((value) => value + 1);
  }

  if (offline || failed || diff.isError || (path === undefined && snapshot?.unavailable))
    return (
      <View className="flex-1 px-4 pt-4">
        <EmptyState
          icon="alert-circle-outline"
          title={
            offline
              ? "Computer offline"
              : snapshot?.unavailableReason === "timeout"
                ? "Timed out reading changes"
                : "Could not read changes"
          }
          text="Check your computer connection and try again."
        />
        <Button onPress={retryChanges}>Retry</Button>
      </View>
    );
  if (root?.kind === "directory" || snapshot?.isGitRepo === false)
    return (
      <EmptyState
        icon="folder-open-outline"
        title="This terminal is not in a git repo"
        text={root?.rootPath ?? root?.name ?? "The working directory is outside a Git repository."}
      />
    );
  if (path !== undefined && diff.data) {
    const entries = snapshot?.entries ?? [];
    const index = entries.findIndex((item) => item.path === path);
    const previous = index > 0 ? entries[index - 1] : undefined;
    const next = index >= 0 ? entries[index + 1] : undefined;
    return (
      <View className="flex-1">
        <TerminalDiff diff={diff.data} />
        <View className="flex-row justify-between px-4 pb-4">
          <Button
            variant="ghost"
            disabled={!previous}
            onPress={() => previous && onFile(previous.path)}
          >
            Previous
          </Button>
          <Button variant="ghost" disabled={!next} onPress={() => next && onFile(next.path)}>
            Next
          </Button>
        </View>
      </View>
    );
  }
  if (path !== undefined || !snapshot)
    return (
      <View className="flex-1 items-center justify-center">
        <Spinner />
      </View>
    );
  if (snapshot.entries.length === 0)
    return (
      <EmptyState
        icon="checkmark-circle-outline"
        title="No uncommitted changes"
        text="Versus HEAD"
      />
    );
  return (
    <FlatList
      className="flex-1"
      contentContainerClassName="px-4 py-4"
      data={snapshot.entries}
      keyExtractor={(item) => item.path}
      ListHeaderComponent={
        <View className="flex-row flex-wrap items-baseline gap-2 px-1 pb-3">
          <Text className="text-label font-semibold text-fg">
            {snapshot.summary.fileCount}
            {snapshot.truncated ? "+" : ""} {snapshot.summary.fileCount === 1 ? "file" : "files"}
          </Text>
          <DiffCounts added={snapshot.summary.added} removed={snapshot.summary.removed} />
          <Text className="flex-1 text-right text-caption text-fg-subtle">Uncommitted vs HEAD</Text>
        </View>
      }
      ListFooterComponent={
        <Text className="px-1 pt-3 text-caption text-fg-subtle">
          View only. Hand code changes to an agent, or switch to Terminal.
        </Text>
      }
      ItemSeparatorComponent={ChangeSeparator}
      renderItem={({ item, index }) => {
        const slash = item.path.lastIndexOf("/");
        const name = item.path.slice(slash + 1);
        const folder = slash < 0 ? undefined : item.path.slice(0, slash);
        const first = index === 0;
        const last = index === snapshot.entries.length - 1;
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={item.path}
            onPress={() => onFile(item.path)}
            className={`min-h-14 flex-row items-center gap-3 bg-surface-card px-4 py-2 ${first ? "rounded-t-2xl" : ""} ${last ? "rounded-b-2xl" : ""}`}
          >
            <Icon name="document-text-outline" size={18} color={colors.fgSubtle} />
            <View className="min-w-0 flex-1">
              <Text numberOfLines={1} className="text-title text-fg">
                {name}
              </Text>
              {folder !== undefined && (
                <Text numberOfLines={1} className="text-caption text-fg-subtle">
                  {folder}
                </Text>
              )}
            </View>
            {item.binary ? (
              <Tag tone="neutral">Binary</Tag>
            ) : (
              <DiffCounts added={item.added} removed={item.removed} />
            )}
            <Icon name="chevron-forward" size={12} color={colors.fgSubtle} />
          </Pressable>
        );
      }}
    />
  );
}

function ChangeSeparator() {
  return <View className="border-b border-line-hair bg-surface-card" />;
}

function DiffCounts({
  added,
  removed,
}: {
  readonly added: number | null;
  readonly removed: number | null;
}) {
  return (
    <View className="flex-row gap-2">
      {added !== null && (
        <Text className="font-mono text-caption text-fg-diff-added">+{added}</Text>
      )}
      {removed !== null && (
        <Text className="font-mono text-caption text-fg-diff-removed">-{removed}</Text>
      )}
    </View>
  );
}

function TerminalDiff({ diff }: { readonly diff: FilesFileDiffReply }) {
  const { meta, hunks } = diff;
  if (meta.binary || meta.oversized || meta.sensitive || hunks.length === 0)
    return (
      <View className="flex-1 justify-center">
        <EmptyState
          icon="document-text-outline"
          title={
            meta.binary
              ? "Binary file"
              : meta.oversized
                ? "File too large to preview"
                : meta.sensitive
                  ? "File preview unavailable"
                  : "No line changes"
          }
          text={meta.path}
        />
      </View>
    );
  return (
    <ScrollView horizontal className="flex-1 bg-surface-card">
      <FlatList
        data={hunks}
        keyExtractor={(hunk) => `${hunk.oldStart}:${hunk.newStart}`}
        renderItem={({ item }) => (
          <View>
            <Text className="bg-fill-faint px-3 py-1 font-mono text-caption text-fg-subtle">
              {item.header}
            </Text>
            {item.lines.map((line) => (
              <Text
                key={`${line.oldLine}:${line.newLine}`}
                numberOfLines={1}
                className={
                  line.kind === "add"
                    ? "bg-fill-diff-added px-3 font-mono text-caption text-fg-diff-added"
                    : line.kind === "remove"
                      ? "bg-fill-diff-removed px-3 font-mono text-caption text-fg-diff-removed"
                      : "px-3 font-mono text-caption text-fg"
                }
              >
                {line.oldLine ?? " "} {line.newLine ?? " "}{" "}
                {line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " "} {line.text}
              </Text>
            ))}
          </View>
        )}
      />
    </ScrollView>
  );
}
