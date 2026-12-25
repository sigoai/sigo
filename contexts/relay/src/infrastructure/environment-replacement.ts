import type {
  ActiveComputer,
  EnvironmentOrigin,
  EnvironmentStatus,
  RelayLink,
} from "../contract.ts";
import {
  findEnvironmentLinkState,
  linkEnvironment,
  listAccountEnvironments,
  recordEnvironmentOrigin,
  type AccountEnvironment,
  type LinkInput,
  type LinkResult,
} from "./environment-links.ts";
import { shownName } from "./environment-names.ts";
import type { PredecessorLink, RelayDatabase } from "./environment-places.ts";
import { beginEnvironmentUnlink, finishEnvironmentUnlink } from "./environment-unlinks.ts";

/** The live Relay state that linking reads and changes. */
export interface RelayLinkControl {
  statuses(environmentIds: string[]): Promise<EnvironmentStatus[]>;
  /** With `onlyOffline`, false means that the computer is online and nothing changed. */
  fenceLink(environmentId: string, generation: string, onlyOffline?: boolean): Promise<boolean>;
  /** With `superseded`, the Host daemon of that link is told that another Environment took its place. */
  disconnectLink(environmentId: string, generation: string, superseded?: RelayLink): Promise<void>;
  publishLink(environmentId: string, link: RelayLink): Promise<boolean>;
}

/** Time for the daemon of a new link to connect. Until then, "offline" does not mean that nothing runs there. */
const STARTING_MS = 30_000;
/** Each retry means that another request changed the same computer in between. */
const MAX_ATTEMPTS = 3;

type Place =
  /** Nothing is in the way. A `predecessor` is fenced and closed, and leaves with the next write. */
  | { kind: "available"; predecessor?: PredecessorLink }
  | { kind: "active"; computer: ActiveComputer };

interface Claim {
  accountId: string;
  environmentId: string;
  origin: EnvironmentOrigin;
  replaces?: string | undefined;
}

/**
 * Links an Environment, and replaces the earlier link of the same computer (ADR-0100): without asking when that computer
 * is offline, and otherwise only when `replaces` names its generation. The Relay closes the old generation before one D1
 * batch swaps the rows, so a request that fails in between is repeated against the same generation.
 */
export async function linkComputer(
  db: RelayDatabase,
  relay: RelayLinkControl,
  input: Omit<LinkInput, "publishLink"> & { replaces?: string | undefined },
): Promise<Exclude<LinkResult, "computer_active" | "predecessor_gone"> | ActiveComputer> {
  const { accountId, environmentId, publicKey } = input;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const own = await findEnvironmentLinkState(db, environmentId);
    if (own && own.accountId !== accountId) return "other_account";
    if (own && own.publicKey !== publicKey) return "key_changed";
    if (own?.unlinking) {
      try {
        await relay.disconnectLink(environmentId, own.generation);
      } catch {
        return "unlink_pending";
      }
      await finishEnvironmentUnlink(db, accountId, environmentId, own.generation);
    }
    let place: Place | undefined;
    try {
      place = await claimPlace(db, relay, input);
    } catch {
      return "link_pending";
    }
    if (!place) continue;
    if (place.kind === "active") return place.computer;
    let result: LinkResult;
    try {
      result = await linkEnvironment(db, {
        ...input,
        predecessor: place.predecessor,
        publishLink: (link) => relay.publishLink(environmentId, link),
      });
    } catch (error) {
      if (place.predecessor) return "link_pending";
      throw error;
    }
    if (result === "computer_active") {
      // Another request took the place at the same time. It is not replaced, even before its daemon connects.
      const { holder } = await readPlace(db, input);
      if (holder) return toActiveComputer(holder);
    } else if (result !== "predecessor_gone") return result;
  }
  return "link_pending";
}

/**
 * Records the origin that a linked daemon reports. It replaces an offline link of the same computer. Beside a running
 * one, both stay and this one is marked. Throws when the Relay is not available; the daemon reports again.
 */
export async function reportEnvironmentOrigin(
  db: RelayDatabase,
  relay: RelayLinkControl,
  link: { accountId: string; environmentId: string; generation: string },
  origin: EnvironmentOrigin,
): Promise<boolean> {
  const place = await claimPlace(db, relay, { ...link, origin });
  return recordEnvironmentOrigin(
    db,
    link,
    origin,
    place?.kind === "available" ? place.predecessor : undefined,
  );
}

/** Undefined when the link to replace changed in between. */
async function claimPlace(
  db: RelayDatabase,
  relay: RelayLinkControl,
  claim: Claim,
): Promise<Place | undefined> {
  const decision = await decide(relay, claim, await readPlace(db, claim));
  if (decision.kind !== "replace") return decision;
  const { accountId } = claim;
  const { environmentId, generation, publicKey } = decision.link;
  await relay.fenceLink(environmentId, generation);
  const marked = await beginEnvironmentUnlink(db, accountId, environmentId, generation);
  if (marked !== "disconnect") return;
  await relay.disconnectLink(environmentId, generation, { accountId, publicKey, generation });
  return { kind: "available", predecessor: { environmentId, generation } };
}

async function decide(
  relay: RelayLinkControl,
  claim: Claim,
  { own, holder, rivals }: Awaited<ReturnType<typeof readPlace>>,
): Promise<Place | { kind: "replace"; link: AccountEnvironment }> {
  // Without a holder, an unlinking link is a replacement that stopped halfway and continues here.
  const rival = holder ?? rivals.find(({ unlinking }) => unlinking) ?? rivals[0];
  if (!rival) return { kind: "available" };
  const active: Place = { kind: "active", computer: toActiveComputer(rival) };
  const hasPlace =
    own !== undefined && !own.originConflict && isSamePlace(own.origin, claim.origin);
  if (claim.replaces !== undefined) {
    const named = rivals.find(({ generation }) => generation === claim.replaces);
    return named && (hasPlace || named === rival) ? { kind: "replace", link: named } : active;
  }
  if (hasPlace) return { kind: "available" };
  if (rival.unlinking || !(await isRunning(relay, rival))) return { kind: "replace", link: rival };
  // A computer that is already in the list stays there, marked as a duplicate.
  return own ? { kind: "available" } : active;
}

async function readPlace(db: RelayDatabase, claim: Claim) {
  const links = await listAccountEnvironments(db, claim.accountId);
  const own = links.find(
    ({ environmentId, unlinking }) => environmentId === claim.environmentId && !unlinking,
  );
  const rivals = links.filter(
    ({ environmentId, origin }) =>
      environmentId !== claim.environmentId && isSamePlace(origin, claim.origin),
  );
  return { own, rivals, holder: findHolder(rivals) };
}

/** The link that has the place, among links of one computer. */
function findHolder(links: AccountEnvironment[]) {
  return links.find(({ originConflict, unlinking }) => !originConflict && !unlinking);
}

/**
 * The Environment that has the place of a link in conflict. While one of the two is still being replaced, both stay in
 * the list with this mark, so that the user can finish it.
 */
export function findDuplicateOf(
  link: AccountEnvironment,
  links: AccountEnvironment[],
): string | undefined {
  if (!link.originConflict) return;
  const same = links.filter(({ origin }) => isSamePlace(origin, link.origin));
  return (findHolder(same) ?? same.find(({ originConflict }) => !originConflict))?.environmentId;
}

function isSamePlace(a: EnvironmentOrigin | undefined, b: EnvironmentOrigin | undefined): boolean {
  if (!a || !b || a.kind === "cloud" || b.kind === "cloud" || a.hostKey !== b.hostKey) return false;
  if (a.kind === "development") return b.kind === "development" && a.label === b.label;
  return b.kind === "installed";
}

async function isRunning(relay: RelayLinkControl, link: AccountEnvironment): Promise<boolean> {
  const [status] = await relay.statuses([link.environmentId]);
  if (status?.online) return true;
  const linkedAt = link.linkedAt.getTime();
  return (status?.lastSeenAt ?? 0) < linkedAt && Date.now() - linkedAt < STARTING_MS;
}

function toActiveComputer(link: AccountEnvironment): ActiveComputer {
  return {
    id: link.environmentId,
    name: shownName(link),
    generation: link.generation,
  };
}
