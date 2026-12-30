import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";

import { agentKey } from "../account/computer-tree.ts";
import type { Computer } from "../account/use-computers.ts";
import { botRows, type AccountBotEntry } from "../bots/bot-rows.ts";
import type { SelectedBotRef } from "../bots/bots-list.tsx";
import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { computerSpacesStore } from "../inbox/computer-spaces-store.ts";
import { terminalPlace } from "../inbox/inbox-view.ts";
import { accountSpaces } from "../inbox/space-list.ts";
import { chooseSpace } from "../inbox/terminals-space-store.ts";
import { reachOf } from "../inbox/terminals-view.ts";
import type { SettingsPage } from "../settings/settings-page.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import type { SearchItem } from "./search-items.ts";

/** The pages of Settings, and the rows in them that people look for by name. */
const SETTINGS: readonly (readonly [name: string, page: SettingsPage])[] = [
  ["Notifications", "notifications"],
  ["Appearance", "appearance"],
  ["Text size", "appearance"],
  ["Terminal colors", "appearance"],
  ["Keyboard", "keyboard"],
  ["Dictation", "keyboard"],
  ["Models", "models"],
  ["Account", "account"],
  ["Plan", "plan"],
];

export interface SearchSource {
  readonly computers: readonly Computer[];
  readonly inboxes: readonly ComputerInbox[];
  readonly bots: readonly AccountBotEntry[];
  readonly now: number;
  readonly openTerminal: (
    reference: TerminalReference,
    title?: string,
    place?: TerminalPlace,
  ) => void;
  readonly openBot: (ref: SelectedBotRef) => void;
  /** Shows the list of Terminals, after a Space was chosen for it. */
  readonly showTerminals: () => void;
  readonly openSettings: (page: SettingsPage) => void;
}

/** Everything that Search can find. The names are on the phone already, so there is nothing to wait for. */
export function useSearchItems({
  computers,
  inboxes,
  bots,
  now,
  openTerminal,
  openBot,
  showTerminals,
  openSettings,
}: SearchSource): readonly SearchItem[] {
  const reads = useStore(computerSpacesStore, (state) => state);
  const { spaces, spaceOf } = accountSpaces(
    computers.map(({ id }) => id),
    reads,
  );
  const terminals = inboxes.flatMap((inbox): SearchItem[] => {
    if (inbox.refused) return [];
    const { computer } = inbox;
    const off = reachOf(inbox) === "away";
    const agents = (inbox.inbox?.entries ?? []).map((entry): SearchItem => {
      const { reference, title, agent, group } = entry;
      return {
        key: agentKey(reference),
        name: title,
        where: spaceOf(entry)?.name ?? computer.name,
        mark: { kind: "agent", agent },
        state: off
          ? undefined
          : group === "attention"
            ? "needs"
            : group === "active"
              ? "working"
              : undefined,
        off,
        open: () => openTerminal(reference, title, terminalPlace(entry, computer.name)),
      };
    });
    const plain = (inbox.inbox?.fallback ?? []).map(({ reference, title }): SearchItem => ({
      key: agentKey(reference),
      name: title,
      where: computer.name,
      mark: { kind: "agent", agent: null },
      off,
      open: () => openTerminal(reference, title, { computer: computer.name }),
    }));
    return [...agents, ...plain];
  });
  return [
    ...terminals,
    ...spaces.map(({ key, name, index, environmentId }): SearchItem => {
      const computer = computers.find(({ id }) => id === environmentId);
      return {
        key,
        name,
        where: computer?.name ?? "",
        mark: { kind: "space", index },
        off: !computer?.online,
        open: () => {
          chooseSpace(key, environmentId);
          showTerminals();
        },
      };
    }),
    ...botRows(bots, now).map(({ key, entry, off, needs, runs }): SearchItem => {
      const { bot, environmentId } = entry;
      return {
        key,
        name: bot.name,
        where: "Bot",
        mark: { kind: "bot", seed: bot.avatar.seed, tone: bot.avatar.tone },
        state: needs ? "needs" : runs ? "working" : undefined,
        off,
        open: () => openBot({ environmentId, botId: bot.id }),
      };
    }),
    ...SETTINGS.map(([name, page]): SearchItem => ({
      key: `settings:${name}`,
      name,
      where: "Settings",
      mark: { kind: "setting" },
      off: false,
      open: () => openSettings(page),
    })),
  ];
}
