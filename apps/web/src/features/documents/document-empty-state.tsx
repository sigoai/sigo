import { Button, EmptyPage } from "../../ui/index.ts";

// Empty Workspace Documents state matching DeskWorkspaceDocuments `empty` (Decisions 0077 and 0185).

export interface DocumentEmptyStateProps {
  readonly canMutate: boolean;
  readonly onCreateDocument: () => void;
}

export function DocumentEmptyState({ canMutate, onCreateDocument }: DocumentEmptyStateProps) {
  return (
    <EmptyPage
      data-slot="documents-empty-state"
      art="page"
      title="Write it down once"
      detail="Plans, steps and decisions that everyone can edit and Bots read first."
    >
      {canMutate ? (
        <Button
          type="button"
          variant="primary"
          data-slot="documents-empty-create"
          onClick={onCreateDocument}
        >
          New Document
        </Button>
      ) : (
        <p className="m-0 text-label text-fg-subtle">Guests have read-only access to Documents.</p>
      )}
    </EmptyPage>
  );
}
