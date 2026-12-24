import type { ComputerSpace } from "@sigo/layout/client";
import type { AccountEnvironments } from "@sigo/relay/contract";
import { Link } from "@tanstack/react-router";
import { ChevronDown, ChevronRight, Cloud, GitBranch, Laptop } from "lucide-react";

import { AgentMark, cn } from "../../../ui/index.ts";
import { computerLink, terminalRouteLink } from "../../environment/computer-links.ts";
import {
  resolveEnvironmentSession,
  type EnvironmentSession,
} from "../../environment/environment-context.ts";
import { useEnvironmentTopology } from "../../environment/environment-projection.ts";
import { useFollowLayouts } from "../../environment/layout-watch.ts";
import {
  isComputerLive,
  layoutSpace,
  spaceWithTerminal,
  useComputerPlaces,
  type SpaceAddress,
} from "../../environment/use-computer-places.ts";
import { useWebAccessState } from "../../security/access-scopes.ts";
import { computerNote, spaceRowText, spaceTerminals } from "./places.ts";
import {
  computerRowClass,
  nestedRowClass,
  rowNoteClass,
  spaceRowClass,
  ownPageOnly,
} from "./sidebar-row.ts";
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
  readonly followed: boolean;
  readonly open: boolean;
  readonly inFront: PlaceInFront | undefined;
  /** Undefined while this browser may not read the computer yet, so there is nothing to unfold. */
  readonly onToggle: (() => void) | undefined;
}

function Branch({ computer, session, cloud, followed, open, inFront, onToggle }: BranchProps) {
  const { client } = session;
  const state = useEnvironmentTopology(client, false, followed);
  const directory = state.projection?.directory;
  useFollowLayouts(client, followed ? (directory?.cores ?? []).map(({ coreId }) => coreId) : []);
  const places = useComputerPlaces(client, directory);
  const note = computerNote({
    online: computer.online || isComputerLive(state),
    status: state.status,
  });
  const offline = note !== undefined;
  const chosen =
    inFront?.space ?? (inFront?.terminal && spaceWithTerminal(places, inFront.terminal));
  const shown = open && places.spaces.length > 0;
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
      <div className="flex items-center">
        <Link
          {...computerLink(computer.id)}
          activeOptions={ownPageOnly}
          aria-current={page(Boolean(inFront?.computer))}
          title={[computer.name, note].filter(Boolean).join(", ")}
          className={cn(computerRowClass, offline ? "text-fg-subtle!" : "text-fg-muted!")}
        >
          <ComputerIcon aria-hidden="true" className="size-4 flex-none text-fg-subtle" />
          <span className="min-w-0 flex-1 truncate">{computer.name}</span>
          {note && (
            <span data-slot="computer-note" className="flex-none text-label text-fg-subtle">
              {note}
            </span>
          )}
        </Link>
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
      {shown &&
        places.spaces.map((space, index) => {
          const selected = chosen?.coreId === space.coreId && chosen.spaceId === space.spaceId;
          return (
            <SpaceBranch
              key={`${space.coreId}:${space.spaceId}`}
              environmentId={computer.id}
              space={space}
              index={index}
              offline={offline}
              current={selected && !inFront?.terminal}
            >
              {selected && (
                <TerminalRows
                  environmentId={computer.id}
                  space={space}
                  places={places}
                  current={inFront?.terminal?.terminalId}
                  offline={offline}
                />
              )}
            </SpaceBranch>
          );
        })}
      {open && !offline && places.layouts && places.spaces.length === 0 && (
        <p className="m-0 flex h-7 items-center pl-8.5 text-body text-fg-subtle">No Spaces</p>
      )}
    </div>
  );
}

function SpaceBranch({
  environmentId,
  space,
  index,
  offline,
  current,
  children,
}: {
  environmentId: string;
  space: ComputerSpace;
  index: number;
  offline: boolean;
  current: boolean;
  children: React.ReactNode;
}) {
  const { label, note, title } = spaceRowText(space);
  return (
    <>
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
      {children}
    </>
  );
}

/** The running terminals of the Space in front. */
function TerminalRows({
  environmentId,
  space,
  places,
  current,
  offline,
}: {
  environmentId: string;
  space: ComputerSpace;
  places: ReturnType<typeof useComputerPlaces>;
  current: string | undefined;
  offline: boolean;
}) {
  const core = places.cores.find(({ coreId }) => coreId === space.coreId);
  const document = layoutSpace(places, space);
  const terminals = core && document ? spaceTerminals(document, core) : [];
  if (terminals.length === 0) return null;
  return (
    <ul aria-label={`Running in ${space.name}`} className="m-0 flex list-none flex-col gap-px p-0">
      {terminals.map(({ terminalId, label, agent }) => {
        const content = (
          <>
            <AgentMark agent={agent} fallback="shell" size="sm" />
            <span className="min-w-0 flex-1 truncate">{label}</span>
          </>
        );
        return (
          <li key={terminalId}>
            {offline ? (
              <span className={cn(nestedRowClass, "text-fg-subtle hover:bg-transparent")}>
                {content}
              </span>
            ) : (
              <Link
                {...terminalRouteLink({ environmentId, coreId: space.coreId, terminalId })}
                data-slot="terminal-row"
                activeOptions={ownPageOnly}
                aria-current={page(terminalId === current)}
                title={label}
                className={cn(nestedRowClass, "text-fg-muted! aria-[current=page]:text-fg!")}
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
