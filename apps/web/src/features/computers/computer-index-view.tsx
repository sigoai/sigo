import type { TerminalDirectory } from "@sigo/terminals/contract";
import { Link, useSearch } from "@tanstack/react-router";

import { AgentMark } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { useBrowserAccountEnvironments } from "../account/account-session.ts";
import { terminalRouteLink } from "../environment/computer-links.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { findSpace, useComputerPlaces } from "../environment/use-computer-places.ts";
import { useEnvironment } from "../environment/use-environment.ts";
import { useRestoredFallback } from "../shell/restore-location.ts";
import { spaceTerminals, type SpaceTerminal } from "../shell/sidebar/places.ts";
import { offlineFor } from "./offline-for.ts";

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

/** The computer, or the Space that `?core=&space=` names, with its running terminals. Tabs and splits of a Space take this place with SIGO-1280. */
export function ComputerIndexView() {
  const { client, environmentId, service } = useEnvironmentContext();
  const { core: coreId, space: spaceId } = useSearch({ strict: false });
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
  const coreGone = !places.cores.some((core) => core.coreId === coreId);
  const layoutRead = places.layouts?.[coreId ?? ""]?.value !== undefined;
  const live = directory !== undefined && !offline;
  let target: "there" | "gone" | undefined;
  if (live && (!wanted || (space && layoutRead))) target = "there";
  else if (live && (coreGone || layoutRead)) target = "gone";
  useRestoredFallback(target);

  const name = computer?.name || directory?.name || "Computer";
  const terminals = space
    ? listed(
        places.cores.filter((core) => core.coreId === coreId),
        (core) => spaceTerminals(space, core),
      )
    : listed(places.cores, (core) => spaceTerminals(undefined, core));
  const { lastSeenAt } = computer ?? {};

  return (
    <section
      aria-label={space ? "Space overview" : "Computer overview"}
      data-slot="computer-overview"
      className="flex min-h-0 flex-1 flex-col pe-2 pt-1 pb-2 in-data-[sidebar=folded]:ps-2 in-data-[sidebar=over]:ps-2"
    >
      <header data-slot="computer-title" className="flex h-11 flex-none items-center gap-2 px-3">
        <h1 className="m-0 min-w-0 truncate text-body font-semibold text-fg">
          {space?.name ?? name}
        </h1>
        {space && <span className="min-w-0 truncate text-body text-fg-subtle">{name}</span>}
      </header>
      <div className="ring-hairline flex min-h-0 flex-1 flex-col overflow-hidden rounded-card bg-surface-card ring-line">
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
          {target === "gone" && (
            <p className="m-0 border-b border-line-hair px-4 py-3 text-body text-fg-muted">
              This Space is closed. These are all terminals of the computer.
            </p>
          )}
          {directory && <TerminalList terminals={terminals} offline={offline} />}
        </div>
      </div>
    </section>
  );
}
