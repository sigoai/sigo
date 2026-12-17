import type { PaletteItem, PaletteItemStatus } from "@sigo/commands";

import type { InboxEntry, InboxGroup } from "./inbox.ts";

// Terminal Palette items (ADR-0065): pure projection of a computer's last authorized snapshot (directory plus Inbox
// entries) into Command palette items. Inbox entries carry the reported agent state; regular live terminals fill in.

/** Primary Command of a terminal Palette item: focus the terminal in the workbench. */
export const OPEN_TERMINAL_COMMAND = "open-terminal";
/** Alternate open of a terminal Palette item (`Cmd+Enter`): open it beside the main area's focused pane. */
export const OPEN_TERMINAL_RIGHT_PANE_COMMAND = "open-terminal-right-pane";

const GROUP_STATUS: Readonly<Record<InboxGroup, PaletteItemStatus>> = {
  attention: "Needs you",
  active: "In progress",
  done: "Done",
  idle: "Idle",
};

interface PaletteCore {
  readonly coreId: string;
  readonly machine?: { readonly name: string } | null | undefined;
  readonly terminals: readonly {
    readonly terminalId: string;
    readonly name: string | null;
    readonly title: string;
    readonly state: "live" | "finished";
    /** Scratch metadata; Scratch terminals are not Palette items. */
    readonly scratch?: unknown;
  }[];
}

export interface TerminalPaletteSnapshot {
  readonly environmentId: string;
  /** Computer display name. */
  readonly computer: string;
  /** Snapshot comes from an offline computer: rows say `Offline`. */
  readonly offline: boolean;
  readonly cores: readonly PaletteCore[];
  /** Inbox entries across computers; only this Environment's entries are used. */
  readonly entries: readonly InboxEntry[];
  /** Name of the Space holding a terminal, if any. */
  readonly spaceName: (coreId: string, terminalId: string) => string | undefined;
  /** Names of Panes showing this terminal in the shared layout. */
  readonly paneNames?: (coreId: string, terminalId: string) => readonly string[] | undefined;
}

function folderName(cwd: string | null): string | undefined {
  return cwd?.split("/").findLast(Boolean);
}

function present(parts: readonly (string | null | undefined)[]): string[] {
  return parts.filter((part): part is string => Boolean(part));
}

function key(coreId: string, address: string): string {
  return JSON.stringify([coreId, address]);
}

function agentStatus(entry: InboxEntry): PaletteItemStatus {
  return entry.state === "error" ? "Error" : GROUP_STATUS[entry.group];
}

/** Terminal items for one computer: reported Inbox entries first, then other live terminals; Scratch is excluded. */
export function terminalPaletteItems(snapshot: TerminalPaletteSnapshot): PaletteItem[] {
  const { environmentId, computer, offline, cores, entries, spaceName } = snapshot;
  const machineOf = new Map(
    cores.flatMap((core) => (core.machine ? [[core.coreId, core.machine.name] as const] : [])),
  );
  const scratch = new Set(
    cores.flatMap(({ coreId, terminals }) =>
      terminals
        .filter((terminal) => terminal.scratch)
        .map(({ terminalId }) => key(coreId, terminalId)),
    ),
  );
  const seen = new Set<string>();
  const items: PaletteItem[] = [];
  const push = (
    coreId: string,
    terminalId: string,
    title: string,
    context: string | undefined,
    extra: { readonly status?: PaletteItemStatus; readonly terms?: readonly string[] },
  ) => {
    const machine = machineOf.get(coreId);
    const subtitleTerms = snapshot.paneNames?.(coreId, terminalId);
    items.push({
      ref: { kind: "terminal", environmentId, coreId, address: terminalId },
      title,
      subtitle: present([computer, machine, context, offline ? "Offline" : undefined]).join(" · "),
      ...((extra.status || offline) && {
        accessories: {
          ...(extra.status && { agentState: extra.status }),
          ...(offline && { offline: true }),
        },
      }),
      searchTerms: present([computer, machine, context, terminalId, ...(extra.terms ?? [])]),
      ...(subtitleTerms?.length && { subtitleTerms }),
      primaryCommand: OPEN_TERMINAL_COMMAND,
      alternateCommand: OPEN_TERMINAL_RIGHT_PANE_COMMAND,
      enterable: false,
    });
  };
  for (const entry of entries) {
    const { reference } = entry;
    if (reference.environmentId !== environmentId) continue;
    const id = key(reference.coreId, reference.terminalId);
    if (scratch.has(id) || seen.has(id)) continue;
    seen.add(id);
    push(
      reference.coreId,
      reference.terminalId,
      entry.title,
      spaceName(reference.coreId, reference.terminalId) ?? folderName(entry.cwd),
      { status: agentStatus(entry), terms: present([entry.agent]) },
    );
  }
  for (const { coreId, terminals } of cores) {
    for (const terminal of terminals) {
      const id = key(coreId, terminal.terminalId);
      if (terminal.state !== "live" || terminal.scratch || seen.has(id)) continue;
      seen.add(id);
      push(
        coreId,
        terminal.terminalId,
        terminal.name || terminal.title || terminal.terminalId,
        spaceName(coreId, terminal.terminalId),
        {},
      );
    }
  }
  return items;
}
