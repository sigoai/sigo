import { DESKTOP_WORKBENCH_HOST, DESKTOP_WORKBENCH_SCHEME } from "@sigo/accounts/contract";

/** How long a window waits for the managed Host daemon before it shows This computer Settings. */
export const managedStartupGraceMs = 10_000;

export const scheme = DESKTOP_WORKBENCH_SCHEME;
export const host = DESKTOP_WORKBENCH_HOST;
export const workbenchUrl = `${scheme}://${host}/`;
export const UPDATE_IDLE_SECONDS = 15 * 60;
export const UPDATE_IDLE_POLL_MS = 5_000;

export const accountChannels = {
  state: "account-state",
  signIn: "account-sign-in",
  openBrowserAgain: "account-open-browser-again",
  cancel: "account-cancel-sign-in",
  signOut: "account-sign-out",
  setService: "account-set-service",
  serviceOrigin: "account-service-origin",
  environments: "account-environments",
  removeEnvironment: "account-remove-environment",
  issueAddDeviceLogin: "account-issue-add-device-login",
  cancelAddDeviceLogin: "account-cancel-add-device-login",
  changed: "account-changed",
} as const;

/** Host daemon lifecycle event (Host capability): pushed to the window when serving state changes so it reconnects terminal streams and re-reports focus. */
export const hostDaemonChangedChannel = "host-daemon-changed";

/** State of the single Host daemon connection: read once by the window, then pushed on every change (ADR-0083). */
export const daemonStateChannels = {
  state: "desktop-daemon-state",
  changed: "daemon-state-changed",
} as const;

export const loginItemChannels = {
  state: "login-item-state",
  set: "login-item-set",
  changed: "login-item-changed",
} as const;

export const relayChannels = {
  origin: "relay-origin",
  credential: "relay-credential",
  grant: "relay-grant",
  cloudRequest: "cloud-request",
} as const;
