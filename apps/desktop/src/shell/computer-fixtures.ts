import type { ComputerSnapshot, UpdaterSnapshot } from "sigo-native";

export function makeFixtureComputerSnapshot(
  corePhase: ComputerSnapshot["corePhase"] = "connected",
): ComputerSnapshot {
  return {
    service: { kind: "running" },
    commandIssue: "none",
    actionError: "",
    actionInFlight: false,
    daemonPid: 1234,
    transport: "normal",
    corePhase,
    coreSocket: "~/.local/state/herdr/core.sock",
    coreSourceKind: "scanned",
    coreCount: 1,
    directoryFreshness: "fresh",
    powerState: "idle",
    inputAllowed: corePhase === "connected",
    degradedCount: 0,
    degradedSummary: "",
    degradedModules: [],
    login: {
      openAtLogin: false,
      loginItemPolicy: "autoFollow",
      loginItemIssue: "none",
      startedHidden: false,
    },
    windowOpen: true,
    trayStatus: corePhase === "connected" ? "Online" : "Offline",
    directoryEventCount: 1,
  };
}

export function makeFixtureUpdaterSnapshot(currentVersion = "0.4.0"): UpdaterSnapshot {
  return {
    state: { kind: "upToDate", confirmed: false },
    currentVersion,
    justUpdated: false,
    announce: false,
    autoCheck: true,
    disabled: false,
    unsyncedChanges: 0,
    syncStopped: false,
    restartWaits: false,
    menuLabel: "Check for Updates...",
    menuEnabled: true,
  };
}
