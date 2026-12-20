import type { DaemonStartupFailure } from "@sigo/environment/contract";

import {
  ComputerServiceView,
  type ComputerServiceViewProps,
} from "../../features/settings/computer-service-view.tsx";
import { SettingsPage } from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

// DeskComputerService (ADR-0083, decisions 0143, 0152 and 0158): Settings > General > This computer, one block per board state.

const failure: DaemonStartupFailure = {
  version: "0.4.0",
  code: "database_locked",
  message: "Could not open the database. Another process is using it.",
  consecutiveFailures: 4,
  firstFailureAt: Date.UTC(2026, 11, 17, 13, 40),
  lastFailureAt: Date.UTC(2026, 11, 17, 14, 2),
};

const degraded = [
  {
    module: "bots_store",
    code: 4,
    message: "file is not a database",
    recoveryAction: "sigo doctor",
  },
  {
    module: "connector:conn_1",
    code: 3,
    message:
      "Connector 'Linear' (linear) credential could not be decrypted and needs re-authorization.",
    recoveryAction: "Reconnect Linear in Connected services (sigo open)",
  },
];

type Shown = Pick<ComputerServiceViewProps, "state"> & Partial<ComputerServiceViewProps>;

/** Keys are the board's `state` values. */
const STATES: Readonly<Record<string, Shown>> = {
  running: { state: { kind: "running" }, serving: true },
  degraded: { state: { kind: "running" }, serving: true, degraded },
  offline: { state: { kind: "offline" } },
  starting: { state: { kind: "starting" } },
  updating: { state: { kind: "updating" } },
  attention: { state: { kind: "attention", reason: "not_running" } },
  startFailed: { state: { kind: "attention", reason: "refused", failure } },
  updateDesktop: {
    state: { kind: "update-desktop", version: "0.5.0" },
    updateLabel: "Update Desktop",
  },
  updateComputer: { state: { kind: "update-computer", version: "0.1.0" } },
  removed: { state: { kind: "removed" } },
};

/** Same code as the states above, but not drawn on the board. */
const VARIANTS: Readonly<Record<string, Shown>> = {
  "action failed": { state: { kind: "attention" }, failed: true },
  "update without a managed service": {
    state: { kind: "update-computer", version: "0.1.0" },
    managed: false,
  },
};

function ComputerServiceGallery() {
  return (
    <div className="flex flex-col gap-6">
      {Object.entries({ ...STATES, ...VARIANTS }).map(([name, shown]) => (
        <GalleryState key={name} title={`This computer: ${name}`} code={`state=${name}`}>
          <SettingsPage className="bg-surface-pane">
            <ComputerServiceView
              managed
              serving={false}
              onAction={() => undefined}
              onCopy={async () => true}
              {...shown}
            />
          </SettingsPage>
        </GalleryState>
      ))}
    </div>
  );
}

export const computerServiceEntries = {
  "computer-service": { covers: [], render: ComputerServiceGallery },
} satisfies GalleryGroup;
