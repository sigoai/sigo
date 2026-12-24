import { isRelayId } from "@sigo/relay/contract";
import { z } from "zod";

import {
  paletteAccountKey,
  paletteOriginKey,
  type PaletteAccount,
} from "../preferences/palette-account.ts";

// Where a person was, so that a new page or a new sign-in returns there. Ids only, one value for
// each Service and account in `localStorage`. An expired session keeps it; signing out clears it.

const PREFIX = "sigo:last-location:v1:";

const id = z.string().min(1).max(256);
const environmentId = z.string().refine(isRelayId);
const lastLocationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("computer"),
    environmentId,
    core: id.optional(),
    space: id.optional(),
    layoutTab: id.optional(),
  }),
  z.object({ kind: z.literal("terminal"), environmentId, coreId: id, terminalId: id }),
  z.object({ kind: z.literal("bot"), environmentId, botId: id }),
  z.object({ kind: z.literal("workspace"), workspaceId: id }),
  z.object({ kind: z.literal("explainer"), explainerId: id }),
]);
export type LastLocation = z.infer<typeof lastLocationSchema>;

/** The location that route params and search name, or undefined on the first-use page. */
export function lastLocationOf(
  params: Readonly<Record<string, string | undefined>>,
  search: {
    readonly workspaces?: string | undefined;
    readonly explainers?: string | undefined;
    readonly core?: string | undefined;
    readonly space?: string | undefined;
    readonly layoutTab?: string | undefined;
  },
): LastLocation | undefined {
  if (search.workspaces) return { kind: "workspace", workspaceId: search.workspaces };
  if (search.explainers) return { kind: "explainer", explainerId: search.explainers };
  const { environmentId: computer, coreId, terminalId, botId } = params;
  if (!computer) return undefined;
  if (coreId && terminalId)
    return { kind: "terminal", environmentId: computer, coreId, terminalId };
  if (botId) return { kind: "bot", environmentId: computer, botId };
  return {
    kind: "computer",
    environmentId: computer,
    ...(search.core &&
      search.space && {
        core: search.core,
        space: search.space,
        ...(search.layoutTab && { layoutTab: search.layoutTab }),
      }),
  };
}

function parse(raw: string | null): LastLocation | undefined {
  if (!raw) return undefined;
  try {
    return lastLocationSchema.safeParse(JSON.parse(raw)).data;
  } catch {
    // A damaged value is no location.
    return undefined;
  }
}

export function readLastLocation(account: PaletteAccount): LastLocation | undefined {
  try {
    return parse(localStorage.getItem(PREFIX + paletteAccountKey(account)));
  } catch {
    // Unreadable storage has no location.
    return undefined;
  }
}

/** Undefined clears it: a person who went home stays there. */
export function recordLastLocation(
  account: PaletteAccount,
  location: LastLocation | undefined,
): void {
  const key = PREFIX + paletteAccountKey(account);
  try {
    if (location) localStorage.setItem(key, JSON.stringify(location));
    else localStorage.removeItem(key);
  } catch {
    // Without storage the next page starts at home.
  }
}

function forget(origin: string, matches: (location: LastLocation | undefined) => boolean): void {
  const prefix = PREFIX + paletteOriginKey(origin);
  try {
    const keys = Array.from({ length: localStorage.length }, (_, at) => localStorage.key(at) ?? "");
    for (const key of keys)
      if (key.startsWith(prefix) && matches(parse(localStorage.getItem(key))))
        localStorage.removeItem(key);
  } catch {
    // Unavailable storage holds nothing to remove.
  }
}

/** Signing out: no account of the Service keeps a location. */
export function clearLastLocation(origin: string): void {
  forget(origin, () => true);
}

/** Lost access to a computer: returning there would ask it for approval again. */
export function forgetLastComputer(origin: string, computer: string): void {
  forget(
    origin,
    (location) =>
      location !== undefined && "environmentId" in location && location.environmentId === computer,
  );
}
