import type { AgentTail } from "@sigo/commands/agent-groups";
import type { AccountEnvironments } from "@sigo/relay/contract";
import { Link } from "@tanstack/react-router";
import { ChevronDown, ChevronRight, Cloud, GitBranch, Laptop, Server } from "lucide-react";
import { Fragment } from "react";

import { FoldTail } from "../../../ui/fold-tail.tsx";
import { cn } from "../../../ui/index.ts";
import { computerLink } from "../../environment/computer-links.ts";
import {
  resolveEnvironmentSession,
  type EnvironmentSession,
} from "../../environment/environment-context.ts";
import { useEnvironmentTopology } from "../../environment/environment-projection.ts";
import { useKnownPlaces } from "../../environment/known-places.ts";
import { useFollowLayouts } from "../../environment/layout-watch.ts";
import {
  isComputerLive,
  spaceWithTerminal,
  useComputerPlaces,
  type PlacedSpace,
  type SpaceAddress,
} from "../../environment/use-computer-places.ts";
import { useAccountInbox } from "../../inbox/account-inbox.ts";
import { useWebAccessState } from "../../security/access-scopes.ts";
import { ComputerMenu, SpaceMenu } from "./place-menus.tsx";
import { computerNote, machineNote, spaceRowText } from "./places.ts";
import {
  computerRowClass,
  nestedRowClass,
  rowNoteClass,
  spaceRowClass,
  ownPageOnly,
} from "./sidebar-row.ts";
import { NewSpaceAction } from "./space-actions.tsx";
import { SpaceMark } from "./space-mark.tsx";

/** What the page shows of this computer; undefined while another computer or page is in front. */
export interface PlaceInFront {
  readonly space?: SpaceAddress | undefined;
  readonly terminal?: { readonly coreId: string; readonly terminalId: string } | undefined;
  /** The computer itself, not one of its Spaces, terminals or Bots. */
  readonly computer: boolean;
}

const page = (current: boolean) => (current ? ("page" as const) : undefined);

/**
 * One computer with its Spaces (rule M3). It reads the computer only while `followed`, and in the
 * background, so listing a computer never asks it for approval.
 */
export function ComputerBranch({
  service,
  ...props
}: { service: URL } & Omit<BranchProps, "session">) {
  const environmentId = props.computer.id;
  const session = useWebAccessState(() => resolveEnvironmentSession({ service, environmentId }));
  return session && <Branch session={session} {...props} />;
}

interface BranchProps {
  readonly computer: AccountEnvironments["environments"][number];
  readonly session: EnvironmentSession;
  readonly cloud: boolean;
  readonly onFilter: (() => void) | undefined;
  readonly shownAlone: boolean;
  readonly followed: boolean;
  readonly open: boolean;
  readonly tail: AgentTail | undefined;
  readonly inFront: PlaceInFront | undefined;
  /** Undefined while this browser may not read the computer yet, so there is nothing to unfold. */
  readonly onToggle: (() => void) | undefined;
}

function Branch({
  computer,
  session,
  cloud,
  onFilter,
  shownAlone,
  followed,
  open,
  tail,
  inFront,
  onToggle,
}: BranchProps) {
  const { client } = session;
  const { keyed, keyRead, inboxes, trusted } = useAccountInbox();
  const inbox = inboxes.find((item) => item.computer.id === computer.id);
  const state = useEnvironmentTopology(client, false, followed);
  const directory = state.projection?.directory;
  useFollowLayouts(client, followed ? (directory?.cores ?? []).map(({ coreId }) => coreId) : []);
  const places = useComputerPlaces(client, directory);
  const [saved] = useKnownPlaces(
    session.service!,
    cloud && !followed && open && trusted.includes(computer.id) ? [computer.id] : [],
  );
  const note = computerNote({
    online: computer.online || isComputerLive(state),
    status: inbox?.refused === "revoked" ? "refused" : state.status,
    notApproved:
      !isComputerLive(state) &&
      (inbox?.refused === "approval" ||
        (keyRead === "ready" && !keyed.includes(computer.id) && !inbox?.connected)),
  });
  const offline = note !== undefined;
  const chosen =
    inFront?.space ?? (inFront?.terminal && spaceWithTerminal(places, inFront.terminal));
  const spaces = places.spaces ?? saved?.spaces ?? [];
  const machines = (directory ? places.cores : (saved?.cores ?? [])).filter(
    ({ machine }) => machine,
  );
  const ownCore = places.cores.find(({ machine }) => !machine);
  const ownLayout =
    !offline && isComputerLive(state) && ownCore && places.layouts?.[ownCore.coreId];
  const ComputerIcon = cloud ? Cloud : Laptop;
  const Chevron = open ? ChevronDown : ChevronRight;

  return (
    <div
      role="group"
      aria-label={computer.name}
      data-slot="computer-branch"
      data-environment-id={computer.id}
      className="flex flex-col gap-px"
    >
      <ComputerMenu
        name={computer.name}
        note={note}
        client={client}
        coreId={ownCore?.coreId}
        layout={ownLayout || undefined}
        onFilter={onFilter}
        shownAlone={shownAlone}
      >
        <div className="flex items-center">
          <Link
            {...computerLink(computer.id)}
            activeOptions={ownPageOnly}
            aria-current={page(Boolean(inFront?.computer))}
            title={[computer.name, note].filter(Boolean).join(", ")}
            className={cn(
              computerRowClass,
              "aria-[current=page]:bg-transparent",
              offline ? "text-fg-subtle!" : "text-fg-muted!",
            )}
          >
            <ComputerIcon aria-hidden="true" className="size-4 flex-none text-fg-subtle" />
            <span className="min-w-0 flex-1 truncate">{computer.name}</span>
            {!open && !offline && tail && <FoldTail tail={tail} />}
            {note && (
              <span data-slot="computer-note" className="flex-none text-label text-fg-subtle">
                {note}
              </span>
            )}
          </Link>
          {ownCore && ownLayout && (
            <NewSpaceAction
              client={client}
              name={computer.name}
              coreId={ownCore.coreId}
              layout={ownLayout || undefined}
            />
          )}
          {onToggle && (
            <button
              type="button"
              aria-expanded={open}
              aria-label={`Spaces on ${computer.name}`}
              onClick={onToggle}
              className="grid size-6 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent text-fg-subtle outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              <Chevron aria-hidden="true" className="size-3" />
            </button>
          )}
        </div>
      </ComputerMenu>
      {open &&
        spaces.map((space, index) => {
          const selected = chosen?.coreId === space.coreId && chosen.spaceId === space.spaceId;
          return (
            <Fragment key={`${space.coreId}:${space.spaceId}`}>
              {space.machine && spaces[index - 1]?.coreId !== space.coreId && (
                <MachineRow machine={space.machine} />
              )}
              <SpaceBranch
                environmentId={computer.id}
                client={client}
                core={places.cores.find(({ coreId }) => coreId === space.coreId)}
                layout={
                  offline || !isComputerLive(state) ? undefined : places.layouts?.[space.coreId]
                }
                space={space}
                index={index}
                offline={offline}
                current={selected}
              />
            </Fragment>
          );
        })}
      {open &&
        machines
          .filter(
            ({ coreId }) =>
              (places.spaces || saved) && !spaces.some((space) => space.coreId === coreId),
          )
          .map(({ coreId, machine }) => machine && <MachineRow key={coreId} machine={machine} />)}
      {open && !offline && places.unreadable && (
        <p
          title="Reload the page. If that does not help, update Sigo on the computer."
          className="m-0 flex h-7 items-center pl-8.5 text-body text-fg-subtle"
        >
          Spaces cannot be read
        </p>
      )}
      {open && !offline && places.layouts && spaces.length === 0 && machines.length === 0 && (
        <p className="m-0 px-2.25 pt-0.5 pb-1 text-label text-fg-subtle">
          The folders you work in.
        </p>
      )}
    </div>
  );
}

/** A remote machine is one more computer to work on, so its row looks the same (rule M3). */
function MachineRow({ machine }: { machine: NonNullable<PlacedSpace["machine"]> }) {
  const note = machineNote(machine);
  return (
    <div
      data-slot="machine-row"
      title={[machine.name, note].filter(Boolean).join(", ")}
      className={cn(computerRowClass, "flex-none text-fg-subtle hover:bg-transparent")}
    >
      <Server aria-hidden="true" className="size-4 flex-none" />
      <span className="min-w-0 flex-1 truncate">{machine.name}</span>
      {note && <span className="flex-none text-label">{note}</span>}
    </div>
  );
}

function SpaceBranch({
  environmentId,
  client,
  core,
  layout,
  space,
  index,
  offline,
  current,
}: {
  environmentId: string;
  client: EnvironmentSession["client"];
  core: ReturnType<typeof useComputerPlaces>["cores"][number] | undefined;
  layout: NonNullable<ReturnType<typeof useComputerPlaces>["layouts"]>[string] | undefined;
  space: PlacedSpace;
  index: number;
  offline: boolean;
  current: boolean;
}) {
  const { label, note, title } = spaceRowText(space);
  return (
    <SpaceMenu client={client} space={space} core={core} watched={layout}>
      <Link
        {...computerLink(environmentId, { core: space.coreId, space: space.spaceId })}
        data-slot="space-row"
        data-space-id={space.spaceId}
        activeOptions={ownPageOnly}
        aria-current={page(current)}
        title={title}
        className={cn(
          space.nested ? nestedRowClass : spaceRowClass,
          offline ? "text-fg-subtle!" : space.nested ? "text-fg-muted!" : "text-fg!",
        )}
      >
        {space.nested ? (
          <GitBranch aria-hidden="true" className="size-3.5 flex-none text-fg-subtle" />
        ) : (
          <SpaceMark index={index} />
        )}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {note && <span className={rowNoteClass}>{note}</span>}
      </Link>
    </SpaceMenu>
  );
}
