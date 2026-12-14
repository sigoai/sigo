import { Button, Kbd } from "../../ui/index.ts";
import type { CreatedTerminal, CreationBanner } from "./new-terminal-outcome.ts";

// Footer actions of the New terminal dialog: cancel, or create again/open an already-created terminal.

export function NewTerminalFooter({
  banner,
  createdInDirectory,
  creating,
  checking,
  submitDisabled,
  isApple,
  onClose,
  onCreated,
}: {
  banner: CreationBanner | undefined;
  /** The lost receipt was confirmed by the shared directory listing. */
  createdInDirectory: boolean;
  creating: boolean;
  checking: boolean;
  submitDisabled: boolean;
  isApple: boolean;
  onClose: () => void;
  onCreated: (created: CreatedTerminal) => void;
}) {
  const openCreated = banner?.openCreated;
  return (
    <div className="flex items-center gap-2 px-5.5 pt-3.5 pb-4.5">
      <span className="flex-1 text-body-sm text-fg-subtle">
        Terminals run in the core and keep running when the window is closed
      </span>
      <Button
        type="button"
        variant="secondary"
        className="px-4 text-body font-medium"
        onClick={onClose}
      >
        {createdInDirectory ? "Close" : "Cancel"}
      </Button>
      {openCreated ? (
        <Button
          type="button"
          variant="accent"
          className="px-4 text-body font-semibold"
          onClick={() => onCreated(openCreated)}
        >
          Open new terminal
        </Button>
      ) : (
        <Button
          type="submit"
          variant="accent"
          className="gap-2 px-4 text-body font-semibold"
          disabled={submitDisabled}
          loading={creating || checking}
        >
          {createdInDirectory ? "Create again" : "Create"}
          <Kbd variant="plain">{isApple ? "⌘↵" : "Ctrl+↵"}</Kbd>
        </Button>
      )}
    </div>
  );
}
