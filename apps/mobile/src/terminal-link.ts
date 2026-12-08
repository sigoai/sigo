import { readTerminalLink, terminalHref, type TerminalReference } from "@sigo/terminals/contract";

// Terminal link: computer under the account opened via Relay
// `sigo://remote?service=<service>&remote=<environmentId>&environment=...&core=...&terminal=...`.
// Used by both deep links and cold-start restoration of the last opened terminal; direct environment addresses are no longer supported.

export interface TerminalLink {
  service: URL;
  environmentId: string;
  reference: TerminalReference;
  href: string;
}

/**
 * Known context for the terminal screen subtitle: last segment of working directory and computer name.
 * Core has no terminal-to-Space mapping, so `folder` is just the cwd directory name and must not be treated as a Space name;
 * deep links and cold starts lack it and fall back to address · core.
 */
export interface TerminalPlace {
  readonly folder?: string;
  readonly computer?: string;
}

/** Header subtitle: "folder · computer" when working directory is known, otherwise "address · core". */
export function terminalPlaceSubtitle(
  place: TerminalPlace | undefined,
  address: string,
  coreId: string,
): string {
  const folder = place?.folder;
  if (!folder) return `${address} · ${coreId}`;
  return place?.computer ? `${folder} · ${place.computer}` : folder;
}

const RELAY_LINK = "sigo://remote";

export function relayTerminalHref(
  service: URL,
  environmentId: string,
  reference: TerminalReference,
): string {
  const query = new URLSearchParams(terminalHref(reference).slice(2));
  query.set("service", service.origin);
  query.set("remote", environmentId);
  return `${RELAY_LINK}?${query.toString()}`;
}

/** Link to a terminal on a computer. */
export function terminalLink(
  service: URL,
  environmentId: string,
  reference: TerminalReference,
): TerminalLink {
  return {
    service,
    environmentId,
    reference,
    href: relayTerminalHref(service, environmentId, reference),
  };
}

/** Parse a deep-link or locally persisted terminal link; returns undefined if invalid or not belonging to the current service. */
export function openTerminalLink(
  input: string,
  service: URL | undefined,
): TerminalLink | undefined {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return;
  }
  if (url.protocol !== "sigo:" || url.hostname !== "remote") return;
  // Open only computers under the service currently signed in to in this app; do not switch services from here.
  if (!service || url.searchParams.getAll("service").join() !== service.origin) return;
  const remote = url.searchParams.getAll("remote");
  if (remote.length !== 1 || !remote[0]) return;
  const target = readTerminalLink(url.search);
  if (target.kind !== "terminal") return;
  return terminalLink(service, remote[0], target.reference);
}

/**
 * Reuse the existing link object when reopening the same terminal: the observation stream identifies the terminal by href,
 * so a new object would recreate the stream and clear take-control receipts and in-flight sends (SIGO-202 A3). Replace only when href differs.
 */
export function reuseTerminalLink(
  current: TerminalLink | undefined,
  next: TerminalLink | undefined,
): TerminalLink | undefined {
  return current?.href === next?.href ? current : next;
}
