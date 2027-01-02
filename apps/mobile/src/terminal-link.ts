import { buildPageAddress, parsePageAddress } from "@sigo/commands";
import { isRelayId } from "@sigo/relay/contract";
import { terminalReferenceSchema, type TerminalReference } from "@sigo/terminals/contract";

import { officialService } from "./account/service-choice.ts";

export interface TerminalLink {
  service: URL;
  environmentId: string;
  reference: TerminalReference;
  href: string;
}

/**
 * Known context for the terminal screen subtitle: last segment of working directory and computer name.
 * Core has no terminal-to-Space mapping, so `folder` is just the cwd directory name and must not be treated as a Space name;
 * deep links lack it and fall back to address · core.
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

const WORKBENCH = "sigo://workbench";

/** Link to a terminal on a computer. The same href identifies the active observation stream. */
export function terminalLink(service: URL, reference: TerminalReference): TerminalLink {
  const path = buildPageAddress(
    { kind: "terminal", ...reference, service: service.origin },
    officialService?.origin,
  );
  return {
    service,
    environmentId: reference.environmentId,
    reference,
    href: WORKBENCH + path,
  };
}

/** A workbench link can only name a Computer on the active Service. */
export function readWorkbenchLink(input: string, service: URL | undefined) {
  if (!service) return;
  const raw = input.trim();
  if (!raw.startsWith(WORKBENCH)) return;
  const page = parsePageAddress(raw.slice(WORKBENCH.length));
  if (page.kind !== "computer" && page.kind !== "terminal") return;
  if (page.service !== undefined && page.service !== service.origin) return;
  if (!isRelayId(page.environmentId)) return;
  if (page.kind === "computer")
    return { kind: "computer", environmentId: page.environmentId } as const;
  const reference = terminalReferenceSchema.safeParse(page);
  if (reference.success)
    return { kind: "terminal", link: terminalLink(service, reference.data) } as const;
}

export function openTerminalLink(
  input: string,
  service: URL | undefined,
): TerminalLink | undefined {
  const target = readWorkbenchLink(input, service);
  return target?.kind === "terminal" ? target.link : undefined;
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
