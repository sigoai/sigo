import type { RequiredUpdate } from "../../features/tasks/use-required-update.ts";
import { WorkspaceSyncProblemMessage } from "../../features/tasks/workspace-sync-problem.tsx";
import { WorkspaceSyncStatus } from "../../features/tasks/workspace-sync-status.tsx";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

function noop() {}

interface Example {
  readonly state: string;
  readonly title: string;
  readonly kind?: "upgrade-required" | "service-behind";
  readonly update?: RequiredUpdate;
}

const EXAMPLES: readonly Example[] = [
  {
    state: "update-required platform=web",
    title: "Too old, in a browser",
    update: { action: { label: "Reload", run: noop } },
  },
  {
    state: "update-required platform=desktop",
    title: "Too old, on Desktop",
    update: { action: { label: "Update", run: noop } },
  },
  {
    state: "update-downloading",
    title: "Downloading",
    update: { progress: "Downloading Sigo 0.2.0, 45%" },
  },
  {
    state: "update-ready",
    title: "Ready to restart",
    update: { progress: "Sigo 0.2.0 is ready", action: { label: "Restart", run: noop } },
  },
  { state: "server-behind", title: "The server is older", kind: "service-behind" },
];

function WorkspaceSyncStoppedGallery() {
  return EXAMPLES.map(({ state, title, kind = "upgrade-required", update = {} }) => (
    <GalleryState key={state} title={title} code={`state=${state}`}>
      <div className="flex w-full max-w-210 min-w-0 flex-col rounded-panel bg-surface-card p-3">
        <div className="mb-8 flex items-center justify-end">
          <WorkspaceSyncStatus state={kind} pendingCount={3} update={update} />
        </div>
        <WorkspaceSyncProblemMessage
          kind={kind}
          workspaceName="Payments"
          update={update}
          onRetry={noop}
        />
      </div>
    </GalleryState>
  ));
}

export const workspaceSyncStoppedEntries = {
  "workspace-sync-stopped": { covers: [], render: WorkspaceSyncStoppedGallery },
} satisfies GalleryGroup;
