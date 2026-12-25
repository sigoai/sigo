// The computers of board IOSSpaces, as the directory, the layouts and the Inbox that would produce them.
import type { LayoutView } from "@sigo/layout/client";
import { NO_INBOX_MARK, type InboxEntry, type TerminalDirectory } from "@sigo/terminals/contract";

type AgentFixture = Pick<InboxEntry, "title" | "agent" | "message" | "group"> & {
  readonly hours?: number;
};
interface SpaceFixture {
  readonly name: string;
  readonly agents?: readonly AgentFixture[];
  /** Name of the Space this one is a worktree of. */
  readonly worktreeOf?: string;
  readonly machine?: string;
}
export interface ComputerFixture {
  readonly name: string;
  readonly directory: TerminalDirectory;
  readonly layouts: (LayoutView | undefined)[];
  readonly entries: readonly InboxEntry[];
}

const HOUR = 60 * 60_000;

type Repository = NonNullable<LayoutView["repositories"]>[string];

function repositoryOf({ name, worktreeOf }: SpaceFixture): Repository {
  const root = `/repos/${worktreeOf ?? name}`;
  return {
    commonDir: `${root}/.git`,
    branch: "main",
    head: null,
    behind: null,
    checkout: {
      path: worktreeOf ? `${root}/.worktrees/${name}` : root,
      branch: worktreeOf ? `feat/${name}` : "main",
      head: null,
      behind: worktreeOf ? 3 : null,
      linked: worktreeOf !== undefined,
    },
    worktrees: [],
  };
}

function computer(name: string, spaces: readonly SpaceFixture[], loose = 0): ComputerFixture {
  const cores = [undefined, ...new Set(spaces.flatMap(({ machine }) => machine ?? []))];
  const terminalsOf = (space: SpaceFixture) =>
    (space.agents ?? []).map((agent, index) => ({
      agent,
      terminalId: `${space.name}-${index}`,
      coreId: space.machine ?? "local",
    }));
  const inCore = (machine: string | undefined) =>
    spaces.filter((space) => space.machine === machine);
  return {
    name,
    directory: {
      environmentId: name,
      name,
      cores: cores.map((machine) => ({
        coreId: machine ?? "local",
        name: machine ?? "default",
        ...(machine !== undefined && {
          machine: {
            id: machine,
            name: machine,
            state: "connected",
            since: null,
            why: null,
            host: null,
            version: null,
          },
        }),
        terminals: [
          ...inCore(machine).flatMap(terminalsOf),
          ...(machine ? [] : Array.from({ length: loose }, (_, i) => ({ terminalId: `run-${i}` }))),
        ].map(({ terminalId }) => ({
          terminalId,
          name: null,
          title: "pnpm test --watch",
          state: "live" as const,
        })),
      })),
    },
    layouts: cores.map((machine) => ({
      version: 1,
      value: {
        spaces: inCore(machine).map((space) => ({
          id: space.name,
          name: space.name,
          tabs: terminalsOf(space).map(({ terminalId }) => ({
            id: terminalId,
            name: null,
            root: { id: terminalId, type: "block", content: { terminal: terminalId } },
          })),
        })),
      },
      repositories: Object.fromEntries(
        inCore(machine).map((space) => [space.name, repositoryOf(space)]),
      ),
    })),
    entries: spaces.flatMap((space) =>
      terminalsOf(space).map(({ agent, terminalId, coreId }) => ({
        title: agent.title,
        agent: agent.agent,
        message: agent.message,
        group: agent.group,
        reference: { environmentId: name, coreId, terminalId },
        createdAt: 1,
        state: null,
        kind: null,
        progress: null,
        since: Date.now() - (agent.hours ?? 0) * HOUR - 60_000,
        turn: 1,
        parent: null,
        cwd: null,
        request: null,
        mark: NO_INBOX_MARK,
      })),
    ),
  };
}

const SIGO: readonly AgentFixture[] = [
  {
    title: "SIGO-13 wrap-up",
    agent: "claude",
    message: "Mark the Android items as unverified and move on to done?",
    group: "attention",
  },
  {
    title: "Computer slowdown check",
    agent: "agy",
    message: "Reading powermetrics needs sudo.",
    group: "attention",
  },
  {
    title: "Audit terminal shortcuts",
    agent: "claude",
    message: "Two wrong shortcuts are fixed",
    group: "done",
    hours: 1,
  },
  { title: "pnpm dev:web", agent: null, message: "Local: http://localhost:5173", group: "active" },
];
const REVIEW: readonly AgentFixture[] = [
  {
    title: "Review MR 769",
    agent: "codex",
    message: "Reading src/routes/orders.ts",
    group: "active",
  },
];
const METRICS: readonly AgentFixture[] = [
  {
    title: "Metrics API",
    agent: "agy",
    message: "Running cargo test --package api",
    group: "active",
  },
];

export const MACBOOK = computer("MacBook Pro", [
  { name: "sigo", agents: SIGO },
  { name: "edgex-web", agents: REVIEW },
  { name: "acme-app" },
]);
export const MAC_MINI = computer("Mac mini", [{ name: "explainers" }, { name: "media" }]);
export const VPS = computer("vps-tokyo", [
  { name: "service-api", agents: METRICS },
  { name: "relay" },
]);
export const WORKTREES = computer(
  "MacBook Pro",
  [
    { name: "edgex-web", agents: REVIEW },
    { name: "airdrop-pack", worktreeOf: "edgex-web", agents: SIGO.slice(0, 1) },
    { name: "mysterybox", worktreeOf: "edgex-web" },
    { name: "acme-app" },
    { name: "service-api", agents: METRICS, machine: "vps-tokyo" },
  ],
  2,
);
export const NEW_COMPUTER = computer("MacBook Pro", []);

/** `sigo` with its last three panes in one tab. */
export const SPLIT: ComputerFixture = { ...MACBOOK, layouts: [splitLayout(SIGO.length)] };

function splitLayout(count: number): LayoutView {
  const [first, ...others] = Array.from({ length: count }, (_, index) => ({
    id: `sigo-${index}`,
    type: "block",
    content: { terminal: `sigo-${index}` },
  }));
  const tabs = [
    ...(first ? [{ id: "first", name: null, root: first }] : []),
    { id: "split", name: null, root: { id: "row", type: "row", children: others } },
  ];
  return { version: 1, value: { spaces: [{ id: "sigo", name: "sigo", tabs }] } };
}
