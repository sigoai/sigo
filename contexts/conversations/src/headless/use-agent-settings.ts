import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { ConversationConfigOption } from "../contract.ts";

/** How long a sent choice shows before the agent's record names it; past it, Chat shows what the agent reports. */
export const SETTING_CONFIRM_MS = 8000;

/** A choice the user made, shown at once in place of `from`, what the agent ran with when it was made. */
interface Chosen {
  readonly value: string;
  readonly from: string;
  readonly phase: "held" | "sending" | "sent";
}

/**
 * The agent's settings as Chat shows them, and how a choice is made (decisions 0114, 0120). A choice shows in its
 * selector at once and stays until the agent's record moves off the value it replaced. One made while the agent works
 * is held and sent once the agent is free: Codex refuses `/model` mid-turn and Claude Code holds it. Leaving Chat drops
 * a held choice, so it never lands after the user switched in the terminal meanwhile.
 */
export function useAgentSettings(
  config: readonly ConversationConfigOption[] | undefined,
  {
    working,
    free,
    setConfig,
  }: {
    /** The agent works on a turn: a choice waits. */
    readonly working: boolean;
    /** The agent neither works nor waits on the user: a waiting choice goes now. */
    readonly free: boolean;
    /** Sends a choice; true once the agent took the command. */
    readonly setConfig: (configId: string, value: string) => Promise<boolean>;
  },
): {
  readonly settings: ConversationConfigOption[] | undefined;
  readonly onSetting: (configId: string, value: string) => void;
} {
  const [chosen, setChosen] = useState<ReadonlyMap<string, Chosen>>(new Map());
  // A model change can report its default effort while the user's newer effort choice is still in flight.
  const [seen, setSeen] = useState(config);
  if (seen !== config) {
    setSeen(config);
    setChosen((current) => {
      const live = [...current].filter(([configId, entry]) => {
        const value = config?.find((setting) => setting.id === configId)?.value;
        return (
          value === entry.from ||
          (entry.phase === "sending" && value !== undefined && value !== entry.value)
        );
      });
      return live.length === current.size ? current : new Map(live);
    });
  }
  const settings = config?.map((setting) => {
    const made = chosen.get(setting.id);
    const choice =
      made && (made.phase === "sending" || made.from === setting.value)
        ? setting.choices.find((option) => option.value === made.value)
        : undefined;
    return choice ? { ...setting, value: choice.value, label: choice.name } : setting;
  });

  /** Replaces `entry` for `configId` with `next`, or drops it; a newer choice stays. */
  const update = (configId: string, entry: Chosen, next?: Chosen) =>
    setChosen((current) => {
      if (current.get(configId) !== entry) return current;
      const updated = new Map(current);
      if (next) updated.set(configId, next);
      else updated.delete(configId);
      return updated;
    });
  // Choices on their way to the agent, so a re-render never sends one twice.
  const sending = useRef(new WeakSet<Chosen>());
  const send = (configId: string, entry: Chosen) => {
    sending.current.add(entry);
    void setConfig(configId, entry.value).then((taken) => {
      if (!taken) return update(configId, entry);
      const sent: Chosen = { ...entry, phase: "sent" };
      update(configId, entry, sent);
      // shortcut: a command the agent takes but never records shows for this long, then gives way to what it reports.
      setTimeout(() => update(configId, sent), SETTING_CONFIRM_MS);
    });
  };

  // One held choice at a time: the next goes once the agent answered this one.
  const sendHeld = useEffectEvent(() => {
    const held = [...chosen].find(([, entry]) => entry.phase === "held");
    if (held && !sending.current.has(held[1])) send(...held);
  });
  useEffect(() => {
    if (free) sendHeld();
  }, [free, chosen]);

  return {
    settings,
    onSetting(configId, value) {
      const from = config?.find((setting) => setting.id === configId)?.value;
      if (from === undefined) return;
      const previous = chosen.get(configId);
      // Choosing what the agent runs with while it works takes the held choice back.
      if (working && value === from) {
        if (previous) update(configId, previous);
        return;
      }
      const entry: Chosen = { value, from, phase: working ? "held" : "sending" };
      setChosen(new Map(chosen).set(configId, entry));
      if (!working) send(configId, entry);
    },
  };
}
