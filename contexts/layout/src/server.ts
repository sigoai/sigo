import { isWriteOutcomeUnknown } from "@sigo/environment/server";
import { HERDR_SEEN_LABEL } from "@sigo/terminals/contract";

import {
  AGENT_PRESETS,
  agentAvailabilitySchema,
  applyMovePane,
  findFilePane,
  layoutIds,
  versionedLayoutSchema,
  layoutVersionSchema,
  paneTerminals,
  type AgentAvailability,
  type AgentPreset,
  type LayoutSnapshot,
  type LayoutSpace,
  type LayoutEdit,
  type LayoutIntent,
  type LayoutNode,
  type VersionedLayout,
  type NewWorktree,
} from "./contract.ts";

const DOCUMENT = "herdr-app";

export interface CoreDocuments {
  read(name: string): Promise<unknown>;
  write(
    name: string,
    version: number,
    value: LayoutSnapshot,
  ): Promise<{ kind: "result"; value: unknown } | { kind: "conflict" }>;
}

export type EditResult =
  | { kind: "conflict"; snapshot: VersionedLayout }
  | {
      kind: "settled";
      snapshot: VersionedLayout;
      obsolete: boolean;
      createdTabId?: string;
      createdPaneId?: string;
      focusedPaneId?: string;
    };

export async function readLayout(documents: CoreDocuments): Promise<VersionedLayout> {
  return versionedLayoutSchema.parse(await documents.read(DOCUMENT));
}

export async function editLayout(
  documents: CoreDocuments,
  { version, intent }: LayoutEdit,
): Promise<EditResult> {
  const snapshot = await readLayout(documents);
  if (snapshot.version !== version) return { kind: "conflict", snapshot };

  if (intent.kind === "create-terminal")
    throw new TypeError("create-terminal goes through createTerminal.");
  const currentDoc = snapshot.value ?? { spaces: [] };
  if (intent.kind === "open-file-pane") {
    const space = currentDoc.spaces.find(({ id }) => id === intent.spaceId);
    const tab = space?.tabs.find(({ id }) => id === intent.tabId);
    if (!tab) return { kind: "settled", snapshot, obsolete: true };
    const existing = findFilePane(tab.root, intent.path);
    if (existing) {
      return { kind: "settled", snapshot, obsolete: false, focusedPaneId: existing.id };
    }
    const { paneId } = layoutIds(intent);
    if (findPane(tab.root, ({ id }) => id === paneId)) {
      return { kind: "settled", snapshot, obsolete: false, createdPaneId: paneId };
    }
  }
  const value = applyIntent(currentDoc, intent);
  if (!value || value === snapshot.value) return { kind: "settled", snapshot, obsolete: !value };
  const result = await documents.write(DOCUMENT, version, value);
  if (result.kind === "conflict")
    return { kind: "conflict", snapshot: await readLayout(documents) };
  return {
    kind: "settled",
    snapshot: { ...layoutVersionSchema.parse(result.value), value },
    obsolete: false,
    ...(intent.kind === "open-file-pane" && { createdPaneId: layoutIds(intent).paneId }),
  };
}

function pane(id: string, terminal: string, title?: string): LayoutNode {
  return { id, type: "block", ...(title && { title }), content: { terminal } };
}

function filePane(id: string, path: string): LayoutNode {
  return { id, type: "block", content: { file: { path } } };
}

function findPane(
  node: LayoutNode,
  matches: (pane: LayoutNode) => boolean,
): LayoutNode | undefined {
  if (node.type === "block") return matches(node) ? node : undefined;
  if (node.type !== "row" && node.type !== "column") return undefined;
  for (const child of node.children ?? []) {
    const pane = findPane(child, matches);
    if (pane) return pane;
  }
  return undefined;
}

/** Split, open a file pane, or close a pane. */
interface PaneEdit {
  kind: "split-pane" | "open-file-pane" | "close-pane";
  id?: string;
  paneId: string;
  direction?: "right" | "down";
  terminal?: string;
  path?: string;
  title?: string | undefined;
}

function editPane(node: LayoutNode, intent: PaneEdit): LayoutNode | null | undefined {
  if (node.type === "block" && node.id === intent.paneId) {
    if (intent.kind === "close-pane") return null;
    if (!intent.id) return undefined;
    const { paneId, groupId } = layoutIds({ id: intent.id });
    const weight = node.size?.weight;
    let nextPane: LayoutNode;
    if (intent.kind === "open-file-pane") {
      if (!intent.path) return undefined;
      nextPane = filePane(paneId, intent.path);
    } else {
      if (!intent.terminal) return undefined;
      nextPane = pane(paneId, intent.terminal, intent.title);
    }
    return {
      id: groupId,
      type: intent.direction === "down" ? "column" : "row",
      ...(weight !== undefined && { size: { weight } }),
      children: [
        node,
        {
          ...nextPane,
          ...(weight !== undefined && { size: { weight } }),
        },
      ],
    };
  }
  if ((node.type !== "row" && node.type !== "column") || !node.children) return undefined;
  for (const [index, child] of node.children.entries()) {
    const updated = editPane(child, intent);
    if (updated === undefined) continue;
    const children = node.children.toSpliced(index, 1, ...(updated ? [updated] : []));
    return children.length ? { ...node, children } : null;
  }
  return undefined;
}

type ResizeSplit = Extract<LayoutIntent, { kind: "resize-split" }>;

/** Update child weights under `splitId`; return undefined (stale) if missing or children mismatch. */
function resizeSplit(node: LayoutNode, intent: ResizeSplit): LayoutNode | undefined {
  if (node.type !== "row" && node.type !== "column") return undefined;
  const children = node.children ?? [];
  if (node.id === intent.splitId) {
    if (
      children.length !== intent.sizes.length ||
      children.some((child, index) => child.id !== intent.sizes[index]?.id)
    )
      return undefined;
    if (children.every((child, index) => child.size?.weight === intent.sizes[index]?.weight))
      return node;
    return {
      ...node,
      children: children.map((child, index) => ({
        ...child,
        size: { ...child.size, weight: intent.sizes[index]?.weight ?? 1 },
      })),
    };
  }
  for (const [index, child] of children.entries()) {
    const updated = resizeSplit(child, intent);
    if (updated === undefined) continue;
    return updated === child ? node : { ...node, children: children.toSpliced(index, 1, updated) };
  }
  return undefined;
}

function newTab(tabId: string, paneId: string, terminal: string, name?: string, title?: string) {
  return {
    id: tabId,
    ...(name && { name }),
    root: { id: tabId, type: "row", children: [pane(paneId, terminal, title)] },
  };
}

type CreateTerminal = Extract<LayoutIntent, { kind: "create-terminal" }>;

/** Check if the placement target exists: new Space always does; new Tab needs Space; split needs Space, Tab, and Pane. */
function placementTarget(document: LayoutSnapshot, placement: CreateTerminal["placement"]) {
  if (placement.kind === "space") return { space: undefined };
  const space = document.spaces.find(({ id }) => id === placement.spaceId);
  if (!space) return undefined;
  if (placement.kind === "tab") return { space };
  if (placement.kind === "tab-current-directory") {
    const sourceTerminal =
      placement.terminal !== null && paneTerminals(space).includes(placement.terminal)
        ? placement.terminal
        : null;
    return { space, sourceTerminal };
  }
  const tab = space.tabs.find(({ id }) => id === placement.tabId);
  const pane = tab && findPane(tab.root, ({ id }) => id === placement.paneId);
  if (!pane) return undefined;
  const sourceTerminal = pane.content?.terminal ?? null;
  if (placement.kind === "split-current-directory" && sourceTerminal !== placement.terminal)
    return undefined;
  return { space, sourceTerminal };
}

/** Insert an already-started terminal into the layout per `placement`; return undefined if the target is gone. */
function placeTerminal(
  document: LayoutSnapshot,
  intent: CreateTerminal,
  address: string,
  cwd: string | null,
): LayoutSnapshot | undefined {
  const { placement, name } = intent;
  const { spaceId, tabId, paneId } = layoutIds(intent);
  if (placement.kind === "space")
    return {
      ...document,
      spaces: [
        ...document.spaces,
        {
          id: spaceId,
          // Omit explicit name to preserve auto-naming; folder is a fallback only when the first terminal's location is unavailable (SIGO-197).
          // Omit when the actual launch cwd is unknown rather than faking a home directory with an empty string (SIGO-200 review L11).
          ...(placement.name?.trim() && { name: placement.name.trim() }),
          ...(cwd ? { folder: cwd } : {}),
          tabs: [newTab(tabId, paneId, address, undefined, name)],
        },
      ],
    };
  if (placement.kind === "tab" || placement.kind === "tab-current-directory") {
    const space = document.spaces.find(({ id }) => id === placement.spaceId);
    if (!space) return undefined;
    const tab = newTab(tabId, paneId, address, name, name);
    return withSpace(document, space, { ...space, tabs: [...space.tabs, tab] });
  }
  if (placement.kind === "split-current-directory" && !placementTarget(document, intent.placement))
    return undefined;
  return applyIntent(document, {
    kind: "split-pane",
    id: intent.id,
    spaceId: placement.spaceId,
    tabId: placement.tabId,
    paneId: placement.paneId,
    direction: placement.direction,
    terminal: address,
    ...(name && { title: name }),
  });
}

function withSpace(
  document: LayoutSnapshot,
  space: LayoutSpace,
  next: LayoutSpace | undefined,
): LayoutSnapshot {
  return {
    ...document,
    spaces: document.spaces.flatMap((item) => (item === space ? (next ? [next] : []) : [item])),
  };
}

type AppliedIntent =
  | Exclude<LayoutIntent, { kind: "create-terminal" }>
  | (Extract<LayoutIntent, { kind: "split-pane" }> & { title?: string });

/**
 * Reorder Spaces by the given order (SIGO-198). Reorder only, no additions/deletions: `order` must contain
 * the exact set of existing IDs; missing, extra, or duplicate IDs are treated as stale (return undefined without writing).
 * Skip writing if already in order.
 */
function reorderSpaces(
  document: LayoutSnapshot,
  order: readonly string[],
): LayoutSnapshot | undefined {
  const current = document.spaces.map(({ id }) => id);
  if (order.length !== current.length) return undefined;
  const byId = new Map(document.spaces.map((space) => [space.id, space]));
  if (new Set(order).size !== current.length) return undefined;
  const spaces = order.flatMap((id) => {
    const space = byId.get(id);
    return space ? [space] : [];
  });
  if (spaces.length !== current.length) return undefined;
  if (spaces.every((space, index) => space.id === current[index])) return document;
  return { ...document, spaces };
}

function applyIntent(document: LayoutSnapshot, intent: AppliedIntent): LayoutSnapshot | undefined {
  if (intent.kind === "reorder-spaces") return reorderSpaces(document, intent.order);
  const space = document.spaces.find(({ id }) => id === intent.spaceId);
  if (!space) return undefined;
  if (intent.kind === "rename" && intent.tabId === undefined) {
    if (space.name === intent.name) return document;
    return withSpace(document, space, { ...space, name: intent.name });
  }

  const tab = space.tabs.find(({ id }) => id === intent.tabId);
  if (!tab) return undefined;
  // Match closing the last pane: remove the Space once its last tab is closed.
  if (intent.kind === "close-tab") {
    const tabs = space.tabs.filter((item) => item !== tab);
    return withSpace(document, space, tabs.length ? { ...space, tabs } : undefined);
  }
  if (intent.kind === "rename") {
    if (tab.name === intent.name) return document;
    return withSpace(document, space, {
      ...space,
      tabs: space.tabs.map((item) => (item === tab ? { ...tab, name: intent.name } : item)),
    });
  }
  if (intent.kind === "move-tab") {
    const from = space.tabs.indexOf(tab);
    const to = Math.min(intent.index, space.tabs.length - 1);
    if (from === to) return document;
    return withSpace(document, space, {
      ...space,
      tabs: space.tabs.toSpliced(from, 1).toSpliced(to, 0, tab),
    });
  }
  if (intent.kind === "resize-split") {
    const root = resizeSplit(tab.root, intent);
    if (!root) return undefined;
    if (root === tab.root) return document;
    return withSpace(document, space, {
      ...space,
      tabs: space.tabs.map((item) => (item === tab ? { ...tab, root } : item)),
    });
  }
  if (intent.kind === "move-pane") {
    const moved = applyMovePane(tab.root, intent);
    if (moved.kind === "noop") return document;
    if (moved.kind !== "updated") return undefined;
    return withSpace(document, space, {
      ...space,
      tabs: space.tabs.map((item) => (item === tab ? { ...tab, root: moved.root } : item)),
    });
  }
  if (intent.kind === "split-pane") {
    const { paneId } = layoutIds(intent);
    if (findPane(tab.root, ({ id }) => id === paneId)) return document;
  }
  if (intent.kind === "open-file-pane") {
    if (findFilePane(tab.root, intent.path)) return document;
    const { paneId } = layoutIds(intent);
    if (findPane(tab.root, ({ id }) => id === paneId)) return document;
  }
  const root = editPane(tab.root, intent);
  if (root === undefined) return undefined;
  const tabs = space.tabs.flatMap((item) =>
    item === tab ? (root ? [{ ...tab, root }] : []) : [item],
  );
  return withSpace(document, space, tabs.length ? { ...space, tabs } : undefined);
}

/** Shared core labels written for new terminals: owning Space and Tab (matching Herdr App and rodeo `herdr.*` semantics). */
export const HERDR_SPACE_LABEL = "herdr.space";
export const HERDR_TAB_LABEL = "herdr.tab";
/** Sigo's own task name label; ignored by other clients' layout mounting. */
export const TERMINAL_NAME_LABEL = "sigo.name";

/** Environment-side capability to launch terminals: resolve worktrees, start via core run, and reclaim terminals. */
export interface TerminalLauncher {
  /**
   * Resolve the cwd for a worktree identifier. `space` is undefined for a new Space (no repo yet):
   * when opening an existing checkout without a Space, the identifier is that checkout path and the environment must verify it still exists;
   * return undefined if the identifier does not belong to the Space's repo (or if given when the Space has no repo).
   */
  cwd(space: LayoutSpace | undefined, worktree: string | null): Promise<string | null | undefined>;
  /** Client-provided starting directory for a new Space (usually the focused terminal's cwd); return undefined to fall back to home. */
  folder?(folder: string): Promise<string | undefined>;
  /** Read the current directory of a source terminal on the same core for direct-split or direct-tab inheritance when available. */
  terminalCwd?(address: string): Promise<string | undefined>;
  /** Resolve a Space's directory or repository checkout as a fallback for direct new tabs when the source terminal cwd is unavailable. */
  spaceCwd?(space: LayoutSpace): Promise<string | undefined>;
  /** Target machine's user home directory, used as a directory fallback for direct splits and direct tabs. */
  homeDirectory?(): Promise<string | undefined>;
  /**
   * Create a new worktree in the repository owning `base` (already validated by `cwd`) and return its cwd.
   * Return a rejection reason if the name/branch is invalid, the directory/branch already exists, or git fails.
   */
  addWorktree(
    base: string,
    request: NewWorktree,
  ): Promise<{ cwd: string } | { rejected: WorktreeRejection }>;
  /**
   * How to launch an agent from the create menu in `cwd`: extra arguments, such as the hook that gives Codex a Chat
   * (ADR-0012) or Sigo's status line that gives Claude Code's Agent limits (ADR-0053), or a program to run instead of
   * the agent's own, such as the Chat bridge; plus labels. Undefined launches the agent plain.
   */
  agentLaunch?(preset: AgentPreset, cwd: string | null): Promise<AgentLaunch | undefined>;
  /**
   * Start the terminal and return its address and actual launch cwd (written to Space `folder`). When `cwd` is null,
   * the target core decides (used by `hc machine` targets to land in that machine's own home directory, SIGO-200).
   */
  run(request: {
    argv: string[];
    cwd: string | null;
    fallbackCwd?: string | null;
    targetLoginShell?: true;
    labels: Record<string, string>;
  }): Promise<{ address: string; cwd: string | null }>;
  kill(address: string): Promise<void>;
}

export interface AgentLaunch {
  /** Runs instead of the agent's own program (an argv, quoted like `args`). */
  readonly program?: readonly string[];
  readonly args: readonly string[];
  readonly labels: Record<string, string>;
}

/**
 * Build argv for a new terminal: always wrap in the user's login shell to match their PATH; omit `-c` when opening a plain shell.
 * An agent stays one command with the launch's args quoted onto it, so core's `foreground.pid` is the agent itself.
 */
export function terminalArgv(
  shell: string,
  run: CreateTerminal["run"],
  launch?: Pick<AgentLaunch, "program" | "args">,
): string[] {
  if (run.kind === "shell") return [shell, "-l"];
  if (run.kind === "agent-preset") {
    const program = launch?.program?.map(shellQuote) ?? [AGENT_PROGRAMS[run.preset]];
    const command = [...program, ...(launch?.args ?? []).map(shellQuote)].join(" ");
    return targetLoginArgv(`${command} <&3 >&4 2>&5 3<&- 4>&- 5>&-`);
  }
  return [shell, "-l", "-c", run.command];
}

/** POSIX single quotes, which zsh, bash and fish all read the same way for text without a backslash. */
const shellQuote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

const AGENT_PROGRAMS: Record<AgentPreset, string> = {
  claude: "claude",
  codex: "codex",
  opencode: "opencode",
  antigravity: "agy",
};

/**
 * Run `command` in the person's login shell (for their PATH) with login profiles on non-TTY standard streams. The
 * original stdin, stdout, and stderr stay open as file descriptors 3, 4, and 5 for probe output and an Agent's PTY.
 */
export function targetLoginArgv(command: string): string[] {
  return [
    "/bin/sh",
    "-c",
    'exec 3<&0 4>&1 5>&2; exec "${SHELL:-/bin/sh}" -l -c "$1" </dev/null >/dev/null 2>&1',
    "sigo-agent",
    command,
  ];
}

const PROBE_MARKER = "sigo-agent-availability:";
const AGENT_PROBE_ARGV = targetLoginArgv(
  AGENT_PRESETS.map(
    (preset) =>
      `type ${AGENT_PROGRAMS[preset]} >/dev/null 2>&1 && printf '\\n${PROBE_MARKER}${preset}=available\\n' >&4 || printf '\\n${PROBE_MARKER}${preset}=missing\\n' >&4`,
  ).join("\n"),
);

export async function probeTabAgents(
  documents: CoreDocuments,
  launcher: TerminalLauncher,
  placement: Extract<CreateTerminal["placement"], { kind: "tab-current-directory" }>,
  execute: (argv: readonly string[], cwd: string | null) => Promise<string | undefined>,
): Promise<AgentAvailability | undefined> {
  const snapshot = await readLayout(documents);
  if (!snapshot.value) return undefined;
  const target = placementTarget(snapshot.value, placement);
  if (!target) return undefined;
  const { cwd } = await currentDirectory(launcher, target.sourceTerminal, target.space);
  if (cwd === undefined) return undefined;
  const stdout = await execute(AGENT_PROBE_ARGV, cwd);
  const lines = stdout?.split(/\r?\n/).filter((line) => line.startsWith(PROBE_MARKER));
  if (lines?.length !== AGENT_PRESETS.length) return undefined;
  const availability = agentAvailabilitySchema.safeParse(
    Object.fromEntries(
      lines.map((line) => {
        const delimiter = line.indexOf("=", PROBE_MARKER.length);
        return [line.slice(PROBE_MARKER.length, delimiter), line.slice(delimiter + 1)];
      }),
    ),
  );
  return availability.data;
}

async function currentDirectory(
  launcher: TerminalLauncher,
  sourceTerminal: string | null | undefined,
  space: LayoutSpace | undefined,
) {
  const requested = sourceTerminal ? await launcher.terminalCwd?.(sourceTerminal) : undefined;
  const spaceFallback = !requested && space ? await launcher.spaceCwd?.(space) : undefined;
  const homeFallback = await (launcher.homeDirectory
    ? launcher.homeDirectory()
    : launcher.cwd(undefined, null));
  return { cwd: requested ?? spaceFallback ?? homeFallback, homeFallback };
}

/** Reason a new worktree was rejected: invalid name, invalid branch, existing path/branch, or git command failure. */
export type WorktreeRejection = "name" | "branch" | "exists" | "failed";

type CreateResult =
  | EditResult
  | { kind: "rejected"; reason: "worktree" | `worktree-${WorktreeRejection}` };

/** Whether a new terminal with the same ID is already in the layout: new Space exists, or new Pane is already in a Tab. */
function alreadyPlaced(document: LayoutSnapshot, intent: CreateTerminal): boolean {
  const { spaceId, paneId } = layoutIds(intent);
  return document.spaces.some(
    ({ id, tabs }) =>
      id === spaceId || tabs.some(({ root }) => findPane(root, ({ id }) => id === paneId)),
  );
}

/** Maximum placement attempts (including the first) when layout writes hit version conflicts. */
const PLACE_ATTEMPTS = 3;

/**
 * Atomically create a terminal (ADR-0008): verify version and placement target, resolve worktree (create new worktree first if requested),
 * start the terminal via core run, then write the layout. On version conflict, re-read the document and retry placement a bounded number of times
 * if the target still exists; if the target is gone (obsolete), the same ID was already placed concurrently, retries are exhausted, or the write fails,
 * kill the newly started terminal and leave the layout unchanged. Skip starting a terminal if the same ID is already placed.
 * A newly created worktree is not rolled back (worktree deletion is out of scope for ADR-0008) and will be reused by retries of the same request.
 */
export async function createTerminal(
  documents: CoreDocuments,
  launcher: TerminalLauncher,
  shell: string,
  { version, intent }: LayoutEdit & { intent: CreateTerminal },
): Promise<CreateResult> {
  const snapshot = await readLayout(documents);
  if (snapshot.version !== version) return { kind: "conflict", snapshot };
  const document = snapshot.value ?? { spaces: [] };
  if (alreadyPlaced(document, intent)) return { kind: "settled", snapshot, obsolete: false };
  const target = placementTarget(document, intent.placement);
  if (!target) return { kind: "settled", snapshot, obsolete: true };
  const { placement } = intent;
  const inherit =
    placement.kind === "split-current-directory" || placement.kind === "tab-current-directory";
  if (inherit && (intent.worktree !== null || intent.newWorktree))
    return { kind: "rejected", reason: "worktree" };
  const requested =
    placement.kind === "space" && placement.folder
      ? await launcher.folder?.(placement.folder)
      : undefined;
  const directory = inherit
    ? await currentDirectory(
        launcher,
        target.sourceTerminal,
        placement.kind === "tab-current-directory" ? target.space : undefined,
      )
    : undefined;
  let cwd = directory
    ? directory.cwd
    : (requested ?? (await launcher.cwd(target.space, intent.worktree)));
  const homeFallback = directory?.homeFallback;
  if (cwd === undefined) {
    if (inherit) throw new Error("Unable to read the remote machine's home directory.");
    return { kind: "rejected", reason: "worktree" };
  }
  if (intent.newWorktree) {
    // A new worktree can only be created inside the Space's repository: reject if there is no repo (worktree is null and cwd is home).
    if (intent.worktree === null || cwd === null) return { kind: "rejected", reason: "worktree" };
    const added = await launcher.addWorktree(cwd, intent.newWorktree);
    if ("rejected" in added) return { kind: "rejected", reason: `worktree-${added.rejected}` };
    cwd = added.cwd;
  }

  const { spaceId, tabId } = layoutIds(intent);
  const targetSpaceId = intent.placement.kind === "space" ? spaceId : intent.placement.spaceId;
  const targetTabId =
    placement.kind === "space" ||
    placement.kind === "tab" ||
    placement.kind === "tab-current-directory"
      ? tabId
      : placement.tabId;
  const agent =
    intent.run.kind === "agent-preset"
      ? await launcher.agentLaunch?.(intent.run.preset, cwd)
      : undefined;
  const started = await launcher.run({
    argv: terminalArgv(shell, intent.run, agent),
    cwd,
    ...(intent.run.kind !== "agent-preset" &&
      homeFallback !== undefined &&
      homeFallback !== cwd && { fallbackCwd: homeFallback }),
    ...((inherit || placement.kind === "space") &&
      intent.run.kind === "shell" && { targetLoginShell: true }),
    labels: {
      // Herdr App / rodeo recognize these shared labels: place into the matching herdr.tab, or create a new Tab in that Space if missing.
      [HERDR_SPACE_LABEL]: targetSpaceId,
      [HERDR_TAB_LABEL]: targetTabId,
      [HERDR_SEEN_LABEL]: "0",
      ...(intent.name && { [TERMINAL_NAME_LABEL]: intent.name }),
      ...agent?.labels,
    },
  });
  let placed: { result: EditResult; placed: boolean };
  try {
    placed = await placeWithRetry(documents, intent, started.address, started.cwd, snapshot);
  } catch (error) {
    // If the layout write (doc.set) was sent but its ack was lost, the layout may already be persisted; do not mistakenly kill the new terminal.
    if (!isWriteOutcomeUnknown(error)) await reclaim(launcher, started.address);
    throw error;
  }
  if (!placed.placed) await reclaim(launcher, started.address);
  return placed.result;
}

/** Persist an already-started terminal into the layout, retrying placement on version conflicts. When `placed` is false, the caller reclaims the terminal. */
async function placeWithRetry(
  documents: CoreDocuments,
  intent: CreateTerminal,
  address: string,
  cwd: string | null,
  initial: VersionedLayout,
): Promise<{ result: EditResult; placed: boolean }> {
  let current = initial;
  for (let attempt = 1; ; attempt++) {
    const value = placeTerminal(current.value ?? { spaces: [] }, intent, address, cwd);
    // The placement target was deleted during the conflict: treat as obsolete just as if it were missing initially.
    if (!value)
      return { result: { kind: "settled", snapshot: current, obsolete: true }, placed: false };
    const result = await documents.write(DOCUMENT, current.version, value);
    if (result.kind === "result")
      return {
        result: {
          kind: "settled",
          snapshot: { ...layoutVersionSchema.parse(result.value), value },
          obsolete: false,
        },
        placed: true,
      };
    const latest = await readLayout(documents);
    // An external client (Herdr App, rodeo) already mounted this terminal into the shared layout via herdr.* labels:
    // it is already placed, so do not reclaim it and do not append a duplicate (SIGO-197).
    if (layoutShowsTerminal(latest.value, address)) {
      const { placement } = intent;
      const space =
        placement.kind === "split-current-directory" || placement.kind === "tab-current-directory"
          ? latest.value?.spaces.find(({ id }) => id === placement.spaceId)
          : undefined;
      const tab =
        placement.kind === "split-current-directory"
          ? space?.tabs.find(({ id }) => id === placement.tabId)
          : placement.kind === "tab-current-directory"
            ? space?.tabs.find(({ root }) =>
                findPane(root, ({ content }) => content?.terminal === address),
              )
            : undefined;
      const pane = tab && findPane(tab.root, ({ content }) => content?.terminal === address);
      return {
        result: {
          kind: "settled",
          snapshot: latest,
          obsolete: false,
          ...(placement.kind === "tab-current-directory" && tab && { createdTabId: tab.id }),
          ...(pane && { createdPaneId: pane.id }),
        },
        placed: true,
      };
    }
    // The same ID was already placed by a concurrent copy of this request: match that response and treat this started terminal as redundant.
    if (alreadyPlaced(latest.value ?? { spaces: [] }, intent))
      return { result: { kind: "settled", snapshot: latest, obsolete: false }, placed: false };
    if (attempt >= PLACE_ATTEMPTS)
      return { result: { kind: "conflict", snapshot: latest }, placed: false };
    current = latest;
  }
}

/** Reclaim a terminal that was not placed into the layout; reclaim failure must not mask the original error. */
async function reclaim(launcher: TerminalLauncher, address: string) {
  try {
    await launcher.kill(address);
  } catch {
    // Reclaim is best-effort: when the core disconnects, the terminal becomes unreachable anyway and the caller still receives the layout write failure.
  }
}

function swapTerminal(node: LayoutNode, from: string, to: string): LayoutNode {
  if (node.type === "row" || node.type === "column") {
    if (!node.children) return node;
    const children = node.children.map((child) => swapTerminal(child, from, to));
    return children.every((child, index) => child === node.children?.[index])
      ? node
      : { ...node, children };
  }
  if (node.type !== "block" || node.content?.terminal !== from) return node;
  return { ...node, content: { ...node.content, terminal: to } };
}

/** Replace all panes hosting `from` with `to` in the document; return the original document unchanged if none match. */
function replaceInDocument(document: LayoutSnapshot, from: string, to: string): LayoutSnapshot {
  let changed = false;
  const spaces = document.spaces.map((space) => {
    const tabs = space.tabs.map((tab) => {
      const root = swapTerminal(tab.root, from, to);
      if (root === tab.root) return tab;
      changed = true;
      return { ...tab, root };
    });
    return tabs.every((tab, index) => tab === space.tabs[index]) ? space : { ...space, tabs };
  });
  return changed ? { ...document, spaces } : document;
}

const REPLACE_ATTEMPTS = 3;

/** Check whether any pane in the document hosts this terminal. */
export function layoutShowsTerminal(document: LayoutSnapshot | null, address: string): boolean {
  return !!document && replaceInDocument(document, address, "") !== document;
}

/** Collect terminal addresses affected when closing a pane or tab from the current layout (deduplicated if a terminal appears twice). */
export function closingTerminals(document: LayoutSnapshot | null, intent: LayoutIntent): string[] {
  if (intent.kind !== "close-pane" && intent.kind !== "close-tab") return [];
  const space = document?.spaces.find(({ id }) => id === intent.spaceId);
  if (!space) return [];
  const tab = space.tabs.find(({ id }) => id === intent.tabId);
  if (!tab) return [];
  // close-tab only affects terminals inside that tab; do not clear labels or kill terminals in other tabs of the same Space (SIGO-197 review).
  if (intent.kind === "close-tab") return [...new Set(collectTerminalAddresses(tab.root, []))];
  const node = findLayoutNode(tab.root, intent.paneId);
  if (node?.type !== "block") return [];
  return [...new Set(collectTerminalAddresses(node, []))];
}

function findLayoutNode(node: LayoutNode, id: string): LayoutNode | undefined {
  if (node.id === id) return node;
  if (node.type !== "row" && node.type !== "column") return undefined;
  for (const child of node.children ?? []) {
    const found = findLayoutNode(child, id);
    if (found) return found;
  }
  return undefined;
}

function collectTerminalAddresses(node: LayoutNode, into: string[]): string[] {
  if (node.type === "row" || node.type === "column")
    for (const child of node.children ?? []) collectTerminalAddresses(child, into);
  else if (node.type === "block" && node.content?.terminal) into.push(node.content.terminal);
  return into;
}

/**
 * After re-running, update panes that displayed the old terminal to show the new one (preserving pane ID, size, and title).
 * Not a user-initiated intent: written by the environment after starting the new terminal, retrying on version conflicts.
 * Returns undefined if no pane hosts the old terminal (already closed or replaced concurrently), letting the caller reclaim the new terminal.
 */
export async function replaceTerminal(
  documents: CoreDocuments,
  from: string,
  to: string,
): Promise<VersionedLayout | undefined> {
  for (let attempt = 0; ; attempt++) {
    const snapshot = await readLayout(documents);
    if (!snapshot.value) return undefined;
    const value = replaceInDocument(snapshot.value, from, to);
    if (value === snapshot.value) return undefined;
    const result = await documents.write(DOCUMENT, snapshot.version, value);
    if (result.kind === "result") return { ...layoutVersionSchema.parse(result.value), value };
    if (attempt + 1 >= REPLACE_ATTEMPTS) throw new Error("Layout kept changing.");
  }
}
