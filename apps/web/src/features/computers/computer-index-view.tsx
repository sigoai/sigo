import type { TerminalDirectory } from "@sigo/terminals/contract";
import { Link, useParams } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

import { AgentMark } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { useBrowserAccountEnvironments } from "../account/account-session.ts";
import { terminalRouteLink } from "../environment/computer-links.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { findSpace, useComputerPlaces } from "../environment/use-computer-places.ts";
import { useEnvironment } from "../environment/use-environment.ts";
import { useRestoredFallback } from "../shell/restore-location.ts";
import { spaceTerminals, type SpaceTerminal } from "../shell/sidebar/places.ts";
import { useWorkbenchTitle } from "../workbench/use-workbench-title.ts";
import { offlineFor } from "./offline-for.ts";
import { useWorkbenchUpdate, WorkbenchNeedsUpdate } from "./workbench-update.tsx";

// The workbench and its wasm load only here and on the page of a terminal. The Desktop build of this
// app leaves them out (apps/web/vite.desktop.config.ts), and Desktop never opens these pages.
const SpacePage = lazy(() => import("../workbench/space-page.tsx"));
const NewSpaceButton = lazy(() => import("../workbench/new-space-button.tsx"));

interface ListedTerminal extends SpaceTerminal {
  readonly coreId: string;
  readonly place: string | undefined;
}

function TerminalList({
  terminals,
  offline,
}: {
  terminals: readonly ListedTerminal[];
  offline: boolean;
}) {
  const { environmentId } = useEnvironmentContext();
  if (terminals.length === 0)
    return (
      <p className="m-0 px-4 py-3 text-body text-fg-muted">
        {offline ? "No terminals were running." : "No terminals are running."}
      </p>
    );
  const row = "flex items-center gap-3 px-4 py-2.5 text-body";
  return (
    <ul aria-label="Terminals" className="m-0 flex list-none flex-col p-0">
      {terminals.map(({ coreId, terminalId, label, agent, place }) => {
        const content = (
          <>
            <AgentMark agent={agent} fallback="shell" />
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <span className="min-w-0 truncate text-label text-fg-subtle">
              {place ? `${place} · ${terminalId}` : terminalId}
            </span>
          </>
        );
        return (
          <li
            key={`${coreId}:${terminalId}`}
            className="not-first:border-t not-first:border-line-hair"
          >
            {offline ? (
              <span className={`${row} text-fg-subtle`}>{content}</span>
            ) : (
              <Link
                {...terminalRouteLink({ environmentId, coreId, terminalId })}
                className={`${row} text-fg! no-underline! outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset`}
              >
                {content}
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function listed(
  cores: readonly TerminalDirectory["cores"][number][],
  terminalsOf: (core: TerminalDirectory["cores"][number]) => readonly SpaceTerminal[],
): ListedTerminal[] {
  return cores.flatMap((core) =>
    terminalsOf(core).map(({ terminalId, label, agent }) => ({
      terminalId,
      label,
      agent,
      coreId: core.coreId,
      place: core.machine?.name,
    })),
  );
}

/**
 * The Space that the path names, with its tabs, or else the computer with its running
 * terminals. A Space of a computer that this browser cannot reach is the list of what ran in it.
 */
export function ComputerIndexView() {
  const { client, environmentId, service } = useEnvironmentContext();
  const { coreId, spaceId } = useParams({ strict: false });
  const { environment } = useEnvironment("terminals");
  const directory = environment.data?.kind === "directory" ? environment.data.directory : undefined;
  const offline = environment.isError || environment.offlineSnapshotAt !== undefined;
  const computer = useBrowserAccountEnvironments(service).data?.environments.find(
    ({ id }) => id === environmentId,
  );
  const now = useNow(offline);
  const places = useComputerPlaces(client, directory);
  const wanted = coreId && spaceId ? { coreId, spaceId } : undefined;
  const space = wanted && findSpace(places, wanted);
  // Only live state decides: a snapshot can have a closed Space, and a listed core that cannot be
  // read says nothing about its Spaces.
  const coreGone = !places.cores.some((each) => each.coreId === coreId);
  const watched = places.layouts?.[coreId ?? ""];
  const layoutRead = watched?.value !== undefined;
  const live = directory !== undefined && !offline;
  let target: "there" | "gone" | undefined;
  if (live && (!wanted || (space && layoutRead))) target = "there";
  else if (live && (coreGone || layoutRead)) target = "gone";
  useRestoredFallback(target);
  const name = computer?.name || directory?.name || "Computer";
  // A Space names itself.
  useWorkbenchTitle(wanted ? undefined : name);
  const update = useWorkbenchUpdate(client, live);
  if (update)
    return <WorkbenchNeedsUpdate client={client} computer={name} canUpdate={update.canUpdate} />;

  const core = places.cores.find((each) => each.coreId === coreId);
  // A lost connection keeps the tabs in place: each terminal says that it connects again.
  if (space && core && watched?.value)
    return (
      <Suspense fallback={null}>
        <SpacePage
          key={`${environmentId}:${core.coreId}`}
          core={core}
          spaceId={space.spaceId}
          name={space.name}
          watched={watched}
        />
      </Suspense>
    );

  const ownCore = places.cores.find(({ machine }) => !machine);
  const ownLayout = live && !space && ownCore && places.layouts?.[ownCore.coreId];
  const terminals = space
    ? listed(
        places.cores.filter((each) => each.coreId === coreId),
        (each) => spaceTerminals(space, each),
      )
    : listed(places.cores, (each) => spaceTerminals(undefined, each));
  const { lastSeenAt } = computer ?? {};
  const empty = Boolean(ownCore && ownLayout && !places.spaces?.length && !places.unreadable);

  return (
    <section
      aria-label={space ? "Space overview" : "Computer overview"}
      data-slot="computer-overview"
      className="flex min-h-0 flex-1 flex-col pe-(--card-gap) pt-1 pb-(--card-gap) in-data-[sidebar=folded]:ps-(--card-gap) in-data-[sidebar=over]:ps-(--card-gap)"
    >
      <div
        className={
          empty ? "flex min-h-0 flex-1 flex-col" : "flex h-11 flex-none items-center gap-2 px-3"
        }
      >
        {!empty && (
          <header data-slot="computer-title" className="flex min-w-0 items-center gap-2">
            <h1 className="m-0 min-w-0 truncate text-body font-semibold text-fg">
              {space?.name ?? name}
            </h1>
            {space && <span className="min-w-0 truncate text-body text-fg-subtle">{name}</span>}
          </header>
        )}
        {ownCore && ownLayout && (
          <Suspense fallback={null}>
            <NewSpaceButton coreId={ownCore.coreId} watched={ownLayout} empty={empty} />
          </Suspense>
        )}
      </div>
      <div
        className={
          empty
            ? "max-h-40 overflow-auto"
            : "ring-hairline flex min-h-0 flex-1 flex-col overflow-hidden rounded-card bg-surface-card ring-line"
        }
      >
        <div className="min-h-0 flex-1 overflow-y-auto">
          {offline && (
            <p
              role="status"
              className="m-0 border-b border-line-hair px-4 py-3 text-body text-fg-muted"
            >
              {computer && !computer.online && lastSeenAt
                ? `${offlineFor(lastSeenAt, now)}.`
                : "Cannot reach this computer."}{" "}
              {directory
                ? "This is what was open when this browser last saw it."
                : "Turn it on and start Sigo there; this page connects by itself."}
            </p>
          )}
          {live && places.unreadable && (
            <p
              role="alert"
              className="m-0 border-b border-line-hair px-4 py-3 text-body text-fg-muted"
            >
              This page cannot read the Spaces of this computer. Reload the page. If that does not
              help, update Sigo on the computer.
            </p>
          )}
          {target === "gone" && (
            <p className="m-0 border-b border-line-hair px-4 py-3 text-body text-fg-muted">
              This Space is closed. These are all terminals of the computer.
            </p>
          )}
          {directory && (!empty || terminals.length > 0) && (
            <TerminalList terminals={terminals} offline={offline} />
          )}
        </div>
      </div>
    </section>
  );
}
