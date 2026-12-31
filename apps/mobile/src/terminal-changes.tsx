// What an agent changed (IOSChanges): every changed file on one page, its lines under its name.
import type { FilesFileDiffReply } from "@sigo/files/client";
import type { FilesChangeEntry, FilesChangesSnapshot, FilesRootInfo } from "@sigo/files/contract";
import { invalidateFileReads } from "@sigo/files/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { FlatList, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { computerName } from "./chat-client.ts";
import type { EnvironmentConnection } from "./environment/connection.ts";
import { useEnvironmentProjection } from "./environment/environment-projection.ts";
import { relayConnectionFor } from "./environment/relay.ts";
import { filesClientFor } from "./files-channel.ts";
import { folderName } from "./inbox/inbox-view.ts";
import { useTerminalEntry } from "./lending/lending-context.ts";
import type { MobileChangesDetail } from "./mobile-navigation.ts";
import { usePageHeader } from "./page-header/page-header-slot.tsx";
import { terminalPageHeader } from "./split/terminal-page-header.tsx";
import { judgeResult, type ResultVerdict } from "./terminal-result.ts";
import { useTerminalSpaceName } from "./terminal-space.ts";
import {
  READING_COLUMN,
  Button,
  ChangeBones,
  ChangeCounts,
  ChangeHead,
  ChangeLines,
  ChangeText,
  type ChangeLine,
} from "./ui/index.ts";

interface ChangesState {
  readonly root?: FilesRootInfo;
  readonly snapshot?: FilesChangesSnapshot;
  readonly failed?: "timeout" | "unavailable";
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
      publish({ failed: "timeout" });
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
          {
            signal,
            onEnd: () => {
              clearTimeout(deadline);
              publish({ failed: "unavailable" });
            },
          },
        );
        if (signal.aborted) stop();
        else unwatch = stop;
      } catch {
        clearTimeout(deadline);
        publish({ failed: "unavailable" });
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

/** More files than this start closed. */
const FILES_OPEN = 5;
/** Lines in one row of the list. */
const PIECE = 40;
const PICTURE = /\.(?:png|jpe?g|gif|webp|avif|heic|bmp|ico|tiff?|svg)$/iu;

export function TerminalChangesScreen({
  entry,
  active,
  onBack,
}: {
  readonly entry: MobileChangesDetail;
  readonly active: boolean;
  /** Back to the chat or the terminal of the agent. Left out where a Space opened the page, which `title` names. */
  readonly onBack?: (() => void) | undefined;
}) {
  const { link, path } = entry;
  const environment = relayConnectionFor(link.service, link.environmentId);
  const { state: connection, retry: retryConnection } = useEnvironmentProjection(
    environment,
    active,
  );
  const offline = connection.disconnectedAt !== undefined || connection.phase === "failed";
  const [retry, setRetry] = useState(0);
  const { root, snapshot, failed } = useTerminalChanges(
    environment,
    link.reference,
    undefined,
    active && !offline,
    retry,
  );
  const spaceName = useTerminalSpaceName(environment, link.reference);
  usePageHeader({
    ...terminalPageHeader({
      title: entry.title,
      subtitle: (onBack && spaceName) ?? "",
      ...(onBack && { reference: link.reference, markSize: 24 }),
    }),
    ground: "grouped",
  });
  const agent = useTerminalEntry(link.reference);
  const { bottom } = useSafeAreaInsets();
  // The file that was tapped in the chat stands first, open by itself.
  const files = snapshot
    ? [...snapshot.entries].sort((a, b) => Number(b.path === path) - Number(a.path === path))
    : [];
  const [turned, setTurned] = useState<ReadonlyMap<string, boolean>>(new Map());
  const chosen = files[0]?.path === path;
  const isOpen = (file: string) =>
    turned.get(file) ?? (chosen ? file === path : files.length <= FILES_OPEN);
  const read = files.filter((file) => isOpen(file.path) && !file.binary);
  const queryClient = useQueryClient();
  const previous = useRef<FilesChangesSnapshot | undefined>(undefined);
  useEffect(() => {
    const before = previous.current;
    previous.current = snapshot;
    // Rewriting a line can leave the counts unchanged. Keep the old diff visible during the refresh.
    if (before && snapshot && !snapshot.unavailable && root) {
      invalidateFileReads(queryClient, ["terminal-diff", link.href, root.handle]);
    }
  }, [link.href, queryClient, root, snapshot]);

  const diffs = useQueries({
    queries: read.map((file) => ({
      queryKey: ["terminal-diff", link.href, root?.handle, file.path],
      queryFn: ({ signal }: { signal: AbortSignal }) => {
        if (root === undefined) throw new Error("Missing root");
        return filesClientFor(environment).readDiff(root.handle, file.path, { signal });
      },
      enabled: active && !offline && root !== undefined,
      retry: false,
      gcTime: 0,
    })),
  });

  function retryChanges() {
    if (offline) retryConnection();
    setRetry((value) => value + 1);
  }

  const computer = computerName(environment);
  if (offline || failed || snapshot?.unavailable)
    return (
      <ChangesPage
        title="The changes did not load"
        text={
          offline
            ? `${computer} is offline. The files are not affected.`
            : `${computer} ${failed === "timeout" || snapshot?.unavailableReason === "timeout" ? "took too long to read them" : "could not read them"}. The files are not affected.`
        }
      >
        <Button full variant="primary" onPress={retryChanges}>
          Try again
        </Button>
      </ChangesPage>
    );
  if (root?.kind === "directory" || snapshot?.isGitRepo === false)
    return (
      <ChangesPage
        title="No changes to compare"
        text={`This terminal is in ${folderName(root?.rootPath ?? null) ?? root?.name ?? "a folder"}, which is not a Git repository.`}
      />
    );
  if (!snapshot)
    return (
      <Ground>
        <ChangeBones />
      </Ground>
    );
  if (files.length === 0)
    return (
      <ChangesPage
        title="Nothing has changed"
        text={`What the agent changes in ${root?.name ?? "this folder"} shows up here.`}
      />
    );
  const { fileCount, added, removed } = snapshot.summary;
  const rows = files.flatMap((file) => {
    const at = read.indexOf(file);
    return fileRows(file, isOpen(file.path), diffs[at]?.data, diffs[at]?.isError === true);
  });
  const finished = agent?.state === "done" || agent?.state === "idle";
  function judge(verdict: ResultVerdict) {
    if (agent) judgeResult(agent, verdict);
    onBack?.();
  }
  const buttons = onBack !== undefined && finished;
  return (
    <Ground>
      <FlatList
        className="flex-1"
        contentContainerClassName={`${READING_COLUMN} px-[16px] pt-[12px]`}
        contentContainerStyle={{ paddingBottom: buttons ? 12 : 24 + bottom }}
        data={rows}
        keyExtractor={({ key }) => key}
        ListHeaderComponent={
          <View className="flex-row items-baseline gap-[10px] px-[4px] pb-[2px]">
            <Text accessibilityRole="header" className="flex-1 text-display-sm font-bold text-fg">
              {`${fileCount}${snapshot.truncated ? "+" : ""} ${fileCount === 1 ? "file" : "files"} changed`}
            </Text>
            <ChangeCounts large added={added} removed={removed} />
          </View>
        }
        renderItem={({ item }) => (
          <ChangeRowView
            row={item}
            onToggle={(file, open) => setTurned(new Map(turned).set(file, !open))}
          />
        )}
      />
      {buttons && (
        <View
          className={`${READING_COLUMN} gap-[8px] px-[16px] pt-[12px]`}
          style={{ paddingBottom: 12 + bottom }}
        >
          <Button full variant="primary" onPress={() => judge("good")}>
            Looks good
          </Button>
          <Button full variant="secondary" onPress={() => judge("change")}>
            Change something…
          </Button>
        </View>
      )}
    </Ground>
  );
}

/** The ground goes down to the edge of the screen, under the space that the stack keeps free there. */
function Ground({ children }: { readonly children: ReactNode }) {
  const { bottom } = useSafeAreaInsets();
  return (
    <View className="flex-1 bg-surface-grouped" style={{ marginBottom: -bottom }}>
      {children}
    </View>
  );
}

type ChangeRow = { readonly key: string } & (
  | { readonly kind: "head"; readonly file: FilesChangeEntry; readonly open: boolean }
  | {
      readonly kind: "lines";
      readonly lines: readonly ChangeLine[];
      readonly digits: number;
      readonly last: boolean;
    }
  | { readonly kind: "text"; readonly text?: string }
);

/** The rows of one file: its head, and while it is open its lines in pieces, or why there are none. */
export function fileRows(
  file: FilesChangeEntry,
  open: boolean,
  diff: FilesFileDiffReply | undefined,
  failed: boolean,
): ChangeRow[] {
  const { path } = file;
  const head: ChangeRow = { key: path, kind: "head", file, open };
  if (!open) return [head];
  const text = (words?: string): ChangeRow[] => [
    head,
    { key: `${path}\ntext`, kind: "text", ...(words !== undefined && { text: words }) },
  ];
  if (file.binary || diff?.meta.binary)
    return text(
      PICTURE.test(path)
        ? "Pictures are not shown here. Open this one on a computer."
        : "This file has no text. Open it on a computer.",
    );
  if (failed) return text("The lines did not load. Close the file and open it again.");
  if (!diff) return text();
  if (diff.meta.oversized)
    return text("This file is too long to show here. Open it on a computer.");
  if (diff.meta.sensitive)
    return text("This file can hold secrets, so its lines are not shown here.");
  const lines = diff.hunks.flatMap((hunk, at): ChangeLine[] => [
    ...(at > 0 ? [{ key: `gap-${at}`, kind: "gap", number: null, text: "" } as const] : []),
    ...hunk.lines.map((line, index): ChangeLine => {
      const kind = line.kind === "add" || line.kind === "remove" ? line.kind : "same";
      return {
        key: `${at}-${index}`,
        kind,
        number: kind === "remove" ? null : line.newLine,
        text: line.text,
      };
    }),
  ]);
  if (lines.length === 0) return text("No lines have changed.");
  const digits = String(
    Math.max(...diff.hunks.map((hunk) => hunk.newStart + hunk.newLines)),
  ).length;
  const pieces = Math.ceil(lines.length / PIECE);
  return [
    head,
    ...Array.from({ length: pieces }, (_, at): ChangeRow => ({
      key: `${path}\n${at}`,
      kind: "lines",
      lines: lines.slice(at * PIECE, (at + 1) * PIECE),
      digits,
      last: at === pieces - 1,
    })),
  ];
}

export function ChangeRowView({
  row,
  onToggle,
}: {
  readonly row: ChangeRow;
  readonly onToggle: (path: string, open: boolean) => void;
}) {
  if (row.kind === "text") return <ChangeText text={row.text} />;
  if (row.kind === "lines")
    return <ChangeLines lines={row.lines} digits={row.digits} last={row.last} />;
  const { file, open } = row;
  const slash = file.path.lastIndexOf("/");
  return (
    <View className="pt-[10px]">
      <ChangeHead
        testID={`change-${file.path}`}
        name={file.path.slice(slash + 1)}
        folder={file.path.slice(0, Math.max(0, slash))}
        added={file.added}
        removed={file.removed}
        kind={file.binary ? (PICTURE.test(file.path) ? "Picture" : "Binary") : undefined}
        open={open}
        onToggle={() => onToggle(file.path, open)}
      />
    </View>
  );
}

/** Nothing to show: one title, one sentence, and a button only when it helps (rule T10). */
function ChangesPage({
  title,
  text,
  children,
}: {
  readonly title: string;
  readonly text: string;
  readonly children?: ReactNode;
}) {
  const { bottom } = useSafeAreaInsets();
  return (
    <Ground>
      <View
        className={`${READING_COLUMN} flex-1 justify-end gap-[8px] px-[20px]`}
        style={{ paddingBottom: 24 + bottom }}
      >
        <Text accessibilityRole="header" className="text-display-sm font-bold text-fg">
          {title}
        </Text>
        <Text accessibilityLiveRegion="polite" className="text-title text-fg-muted">
          {text}
        </Text>
        {children && <View className="pt-[16px]">{children}</View>}
      </View>
    </Ground>
  );
}
