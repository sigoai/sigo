import { type Accessor, Clipboard, signal } from "nsh";
import {
  type ComputerSnapshot,
  SigoComputer,
  SigoUpdater,
  type UpdaterSnapshot,
} from "sigo-native";

import type { ServiceAction } from "./computer-format.ts";

const ACTIONS: Readonly<Record<ServiceAction, () => Promise<unknown>>> = {
  turnOff: () => SigoComputer.turnOff(),
  turnOn: () => SigoComputer.turnOn(),
  tryAgain: () => SigoComputer.tryAgain(),
  reconnect: () => SigoComputer.reconnect(),
  openLoginItems: () => SigoComputer.openLoginItemsSettings(),
  updateDesktop: () => SigoUpdater.checkAndDownload(),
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
  return {
    run: (action: ServiceAction) => attempt(ACTIONS[action]),
    setOpenAtLogin: (enabled: boolean) => attempt(() => SigoComputer.setOpenAtLogin(enabled)),
    copy: (text: string) => attempt(() => Clipboard.writeText(text)),
    busy: () =>
      snapshot().actionInFlight ||
      (updatesDesktop() && ["checking", "downloading"].includes(updater?.().state ?? "")),
    error: () =>
      failure() || snapshot().actionError || (updatesDesktop() && updater?.().errorMessage) || "",
  };
}
