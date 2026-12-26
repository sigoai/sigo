import type { ComputerSnapshot, UpdaterSnapshot } from "sigo-native";

export function makeFixtureComputerSnapshot(
  corePhase: ComputerSnapshot["corePhase"] = "connected",
): ComputerSnapshot {
  return {
    service: { kind: "running" },
    actionError: "",
    actionInFlight: false,
    daemonPid: 1234,
    transportBannerVisible: false,
    plannedRestartInFlight: false,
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
    openAtLogin: false,
    loginItemPolicy: "autoFollow",
    loginItemIssue: "none",
    startedHidden: false,
    windowOpen: true,
    trayStatus: corePhase === "connected" ? "Online" : "Offline",
    directoryEventCount: 1,
    revision: 1,
  };
}

export function makeFixtureUpdaterSnapshot(currentVersion = "0.4.0"): UpdaterSnapshot {
  return {
    state: "upToDate",
    currentVersion,
    availableVersion: "",
    minimumVersion: "",
    releaseNotes: "",
    releaseNotesUrl: "",
    downloadUrl: "",
    progressPercent: 0,
    errorMessage: "",
    autoCheck: true,
    dismissedVersion: "",
    toastVisible: false,
    bannerRequired: false,
    restarting: false,
    suppressConnectionNotices: false,
    menuLabel: "Check for Updates...",
    menuEnabled: true,
    disabled: false,
    revision: 1,
  };
}
