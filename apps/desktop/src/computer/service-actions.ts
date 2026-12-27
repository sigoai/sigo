import { type Accessor, Clipboard, signal } from "nsh";
import {
  type ComputerSnapshot,
  SigoComputer,
  SigoUpdater,
  type UpdaterSnapshot,
} from "sigo-native";

import { updateStatus } from "../updater/update-words.ts";
import type { ServiceAction } from "./computer-format.ts";

const ACTIONS: Readonly<Record<ServiceAction, () => Promise<unknown>>> = {
  turnOff: () => SigoComputer.turnOff(),
  turnOn: () => SigoComputer.turnOn(),
  tryAgain: () => SigoComputer.tryAgain(),
  reconnect: () => SigoComputer.reconnect(),
  openLoginItems: () => SigoComputer.openLoginItemsSettings(),
  updateDesktop: async () => SigoUpdater.updateNow(),
  restartDesktop: () => SigoUpdater.installAndRestart(),
};

/** Runs this computer's one step at a time and keeps the last failure to show. */
export function createServiceActions(
  snapshot: Accessor<ComputerSnapshot>,
  updater?: Accessor<UpdaterSnapshot>,
) {
  const failure = signal("");
  async function attempt(step: () => Promise<unknown>) {
    failure.set("");
    try {
      await step();
    } catch (error) {
      failure.set(String(error));
    }
  }
  const updatesDesktop = () => snapshot().service.kind === "updateDesktop";
  const updateState = () => (updatesDesktop() ? updater?.().state : undefined);
  const updateFailure = () => {
    const state = updateState();
    if (state?.kind === "failed") return updateStatus(updater!()).description ?? "";
    // Asked for, and the feed has nothing that would help.
    return state?.kind === "upToDate" && state.confirmed ? "There is no newer version yet." : "";
  };
  return {
    run: (action: ServiceAction) => attempt(ACTIONS[action]),
    setOpenAtLogin: (enabled: boolean) => attempt(() => SigoComputer.setOpenAtLogin(enabled)),
    copy: (text: string) => attempt(() => Clipboard.writeText(text)),
    busy: () =>
      snapshot().actionInFlight ||
      ["checking", "downloading", "preparing", "restarting"].includes(updateState()?.kind ?? ""),
    error: () => failure() || snapshot().actionError || updateFailure(),
  };
}
