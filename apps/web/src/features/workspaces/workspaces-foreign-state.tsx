import { Button } from "../../ui/index.ts";
import { WorkspacesLoading } from "./workspaces-status.tsx";

export function WorkspacesForeignProjectError({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <div data-slot="workspaces-view" className="workspaces-view">
      <section className="flex min-h-0 flex-1 items-center justify-center gap-3 text-body">
        <span role="status">Could not load this Project.</span>
        <Button variant="secondary" onClick={onRetry}>
          Retry
        </Button>
      </section>
    </div>
  );
}

export function WorkspacesForeignLoading() {
  return (
    <div data-slot="workspaces-view" className="workspaces-view">
      <section className="ring-hairline mr-2 mb-2 ml-3 flex min-h-0 flex-1 flex-col overflow-hidden rounded-panel bg-surface-card text-body text-fg-muted shadow-rest ring-line-hair">
        <WorkspacesLoading />
      </section>
    </div>
  );
}
