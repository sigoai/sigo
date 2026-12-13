import { createHash } from "node:crypto";
import { posix } from "node:path";

import {
  WORKTREE_ENTER_PATH,
  worktreeCatalogRequestSchema,
  worktreeEnterRequestSchema,
} from "@sigo/environment/contract";
import {
  CoreRpcError,
  isWriteOutcomeUnknown,
  type CoreSession,
  type CoreSessions,
  type WorktreeCatalogTarget,
} from "@sigo/environment/server";
import {
  layoutIds,
  spacePlace,
  type LayoutSpace,
  type VersionedLayout,
  type WorktreeReceipt,
} from "@sigo/layout/contract";
import {
  createTerminal,
  HERDR_SPACE_LABEL,
  HERDR_TAB_LABEL,
  layoutShowsTerminal,
  readLayout,
} from "@sigo/layout/server";
import { z } from "zod";

import { loginShell } from "./workbench-agent-launch.ts";
import type {
  WorkbenchAccess,
  WorkbenchOptions,
  WorkbenchRepositories,
  WorkbenchRequest,
} from "./workbench-contract.ts";
import { reject, send } from "./workbench-http.ts";
import { coreTerminalLauncher } from "./workbench-terminal-launcher.ts";

const coreCwd = z.string().min(1).max(4096).nullish();

/** Worktree catalog and Space entry routes. */
const worktreeEntries = new WeakMap<CoreSessions, Map<string, Promise<unknown>>>();

/** Keep checkout creation and Space entry together across callers on the same target core. */
function enterInOrder(
  sessions: CoreSessions,
  coreId: string,
  enter: () => Promise<Response>,
): Promise<Response> {
  const queue = worktreeEntries.get(sessions) ?? new Map();
  worktreeEntries.set(sessions, queue);
  const before = queue.get(coreId) ?? Promise.resolve();
  const after = before.then(enter, enter);
  queue.set(coreId, after);
  return after.finally(() => {
    if (queue.get(coreId) === after) queue.delete(coreId);
  });
}

type WorktreeTarget = {
  core: CoreSession;
  git: WorktreeCatalogTarget;
  repositories: WorkbenchRepositories;
  signal: AbortSignal;
};

function worktreeSpaceLookup({ core, git, repositories, signal }: WorktreeTarget, spaceId: string) {
  const place = (space: LayoutSpace) => spacePlace(space, repositories.cwds(core.coreId));
  const sourceSpace = (snapshot: VersionedLayout) =>
    snapshot.value?.spaces.find(({ id }) => id === spaceId);
  return {
    documents: core.documents(signal),
    sourceSpace,
    async sourceCheckout(snapshot: VersionedLayout) {
      const space = sourceSpace(snapshot);
      const cwd = space && place(space);
      if (!cwd) throw new Error("Space checkout unavailable.");
      return git.location(cwd);
    },
    async findSpaces(snapshot: VersionedLayout, commonDir: string, paths: Set<string>) {
      const spaces = new Map<string, LayoutSpace>();
      for (const space of snapshot.value?.spaces ?? []) {
        signal.throwIfAborted();
        const cwd = place(space);
        if (!cwd) continue;
        const location = await git.location(cwd).catch(() => undefined);
        if (
          location?.commonDir === commonDir &&
          paths.has(location.checkout) &&
          !spaces.has(location.checkout)
        )
          spaces.set(location.checkout, space);
      }
      return spaces;
    },
  };
}

function worktreeAccessEnded(access: WorkbenchAccess, signal: AbortSignal) {
  return !access.active() || signal.aborted;
}

async function readWorktreeCatalog(
  target: WorktreeTarget,
  { source: expected, branch, spaceId }: z.infer<typeof worktreeCatalogRequestSchema>,
  access: WorkbenchAccess,
) {
  const { git, signal } = target;
  const spaces = worktreeSpaceLookup(target, spaceId);
  const snapshot = await readLayout(spaces.documents);
  const source = await spaces.sourceCheckout(snapshot);
  if (worktreeAccessEnded(access, signal)) return reject(401, "session_required");
  if (
    expected &&
    (!source || source.commonDir !== expected.commonDir || source.checkout !== expected.checkout)
  )
    return reject(422, "worktree_source_changed");
  if (!source) return send(200, { kind: "not-git" });
  const catalog = await git.catalog(source);
  const [intent, existing] = await Promise.all([
    branch ? git.branchIntent(catalog, branch) : undefined,
    // Preview calls only consume the intent.
    branch
      ? undefined
      : spaces.findSpaces(
          snapshot,
          source.commonDir,
          new Set(catalog.checkouts.map(({ path }) => path)),
        ),
  ]);
  if (worktreeAccessEnded(access, signal)) return reject(401, "session_required");
  return send(200, {
    ...catalog,
    kind: "repository",
    intent,
    checkouts: catalog.checkouts.map(({ branch, head, path }) => {
      const space = existing?.get(path);
      return {
        branch,
        head,
        path,
        space: space && { id: space.id, name: space.name?.trim() || posix.basename(path) },
      };
    }),
  });
}

const recoveryDirectorySchema = z.array(
  z.object({
    address: z.string().min(1),
    state: z.enum(["live", "finished"]),
    cwd: coreCwd,
    labels: z.record(z.string(), z.string()).optional(),
  }),
);

class WorktreeLaunchUncertain extends Error {}
class WorktreeControlDenied extends Error {}

async function recoverWorktreeTerminal(
  { core, signal }: WorktreeTarget,
  snapshot: VersionedLayout,
  id: string,
  cwd: string,
) {
  const directory = recoveryDirectorySchema.safeParse(
    await core.readDirectory(signal).catch(() => undefined),
  );
  if (!directory.success) throw new WorktreeLaunchUncertain();
  const { spaceId, tabId } = layoutIds({ id });
  const matches = directory.data.filter(
    ({ labels }) => labels?.[HERDR_SPACE_LABEL] === spaceId && labels[HERDR_TAB_LABEL] === tabId,
  );
  if (!matches.length) return undefined;
  const [match] = matches;
  if (
    matches.length !== 1 ||
    !match ||
    match.state !== "live" ||
    match.cwd !== cwd ||
    layoutShowsTerminal(snapshot.value, match.address)
  )
    throw new WorktreeLaunchUncertain();
  return { address: match.address, cwd };
}

// If a launch may still be in flight, an empty directory response cannot justify a second launch.
const uncertainWorktreeLaunches = new WeakMap<CoreSessions, Set<string>>();

async function enterWorktreeSpace(
  target: WorktreeTarget,
  { source, choice, spaceId }: z.infer<typeof worktreeEnterRequestSchema>,
  { coreSessions, layoutWatches }: WorkbenchOptions,
  access: WorkbenchAccess,
) {
  const { core, git, repositories, signal } = target;
  const spaces = worktreeSpaceLookup(target, spaceId);
  const { documents } = spaces;
  function admit() {
    signal.throwIfAborted();
    if (!access.active() || !access.mayControl()) throw new WorktreeControlDenied();
  }
  if (worktreeAccessEnded(access, signal)) return reject(401, "session_required");
  const current = await spaces.sourceCheckout(await readLayout(documents));
  if (current?.commonDir !== source.commonDir || current.checkout !== source.checkout)
    return reject(422, "worktree_source_changed");
  const catalog = await git.catalog(source);
  if (worktreeAccessEnded(access, signal)) return reject(401, "session_required");
  if (choice.kind === "branch" && choice.expected.kind !== "open" && !access.mayControl())
    return reject(403, "control_denied");
  const checkout =
    choice.kind === "branch"
      ? await git.forBranch(catalog, choice.branch, choice.expected, admit)
      : catalog.checkouts.some(({ path }) => path === choice.path)
        ? { path: choice.path }
        : { problem: "invalid_worktree" };
  if ("problem" in checkout) return reject(422, checkout.problem);

  const { path } = checkout;
  // Create and Open use the same placement IDs for a verified checkout on this core.
  const hash = createHash("sha256")
    .update(JSON.stringify([core.coreId, source.commonDir, path]))
    .digest("hex");
  const id = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  const uncertain = uncertainWorktreeLaunches.get(coreSessions) ?? new Set<string>();
  uncertainWorktreeLaunches.set(coreSessions, uncertain);
  const launcher = coreTerminalLauncher(core, repositories, core.coreId, signal);
  const receipt = (spaceId: string, snapshot: VersionedLayout) => {
    uncertain.delete(id);
    return send(200, { spaceId, checkout: path, snapshot } satisfies WorktreeReceipt);
  };
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (worktreeAccessEnded(access, signal)) return reject(401, "session_required");
    const snapshot = await readLayout(documents);
    const existing = (await spaces.findSpaces(snapshot, source.commonDir, new Set([path]))).get(
      path,
    );
    const verified = await git.verify(source, path);
    if (worktreeAccessEnded(access, signal)) return reject(401, "session_required");
    if (!verified) return reject(422, "invalid_worktree");
    const space = (path === source.checkout && spaces.sourceSpace(snapshot)) || existing;
    if (space) return receipt(space.id, snapshot);
    if (!access.mayControl()) return reject(403, "control_denied");
    let adopted = false;
    const result = await createTerminal(
      documents,
      {
        ...launcher,
        cwd: () => git.verify(source, path),
        async run(request) {
          const recovered = await recoverWorktreeTerminal(target, snapshot, id, verified);
          admit();
          if (recovered) {
            adopted = true;
            return recovered;
          }
          if (uncertain.has(id)) throw new WorktreeLaunchUncertain();
          try {
            return await launcher.run(request);
          } catch (error) {
            if (isWriteOutcomeUnknown(error)) uncertain.add(id);
            throw error;
          }
        },
        // An adopted shell can be retried if this layout placement fails.
        async kill(address) {
          if (!adopted) await launcher.kill(address);
        },
      },
      loginShell(),
      {
        coreId: core.coreId,
        version: snapshot.version,
        intent: {
          kind: "create-terminal",
          id,
          placement: { kind: "space" },
          run: { kind: "shell" },
          worktree: path,
        },
      },
    );
    if (result.kind === "conflict") continue;
    if (result.kind !== "settled" || result.obsolete) return reject(422, "invalid_worktree");
    layoutWatches?.notify(core.coreId, result.snapshot);
    if (worktreeAccessEnded(access, signal)) return reject(401, "session_required");
    return receipt(layoutIds({ id }).spaceId, result.snapshot);
  }
  return reject(503, "layout_unavailable");
}

export async function worktrees(
  request: WorkbenchRequest,
  options: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  const entering = request.path === WORKTREE_ENTER_PATH;
  if (await access.authorize(entering ? "layout-edit" : "layout-read", body))
    return reject(403, "invalid_proof");
  const entry = entering ? worktreeEnterRequestSchema.safeParse(body) : undefined;
  const parsed = entry ?? worktreeCatalogRequestSchema.safeParse(body);
  if (!parsed.success) return reject(400, "invalid_request");

  const controller = new AbortController();
  const unwatch = access.watch(controller);
  const signal = request.signal
    ? AbortSignal.any([controller.signal, request.signal])
    : controller.signal;
  try {
    const core = await options.coreSessions.find(parsed.data.coreId, signal);
    if (!core) return reject(404, "core_unavailable");
    const repositories = options.repositories;
    const git = repositories?.projectorFor(core).worktreeTarget?.(signal);
    if (!repositories || !git) return reject(503, "worktree_catalog_unavailable");
    const target = { core, git, repositories, signal };
    if (entry?.success)
      return await enterInOrder(options.coreSessions, core.coreId, () =>
        enterWorktreeSpace(target, entry.data, options, access),
      );
    return await readWorktreeCatalog(
      target,
      worktreeCatalogRequestSchema.parse(parsed.data),
      access,
    );
  } catch (error) {
    if (worktreeAccessEnded(access, signal)) return reject(401, "session_required");
    if (isWriteOutcomeUnknown(error) || error instanceof WorktreeLaunchUncertain)
      return reject(504, "outcome_unknown");
    if (error instanceof WorktreeControlDenied) return reject(403, "control_denied");
    if (
      error instanceof CoreRpcError &&
      error.method === "terminal.run" &&
      error.kind === "spawn_failed"
    )
      return reject(503, "worktree_spawn_failed");
    return reject(503, entering ? "worktree_open_failed" : "worktree_catalog_unavailable");
  } finally {
    unwatch();
  }
}
