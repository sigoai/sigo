import { Button } from "../../ui/index.ts";

// DeskStateEmptyWork board (decision 0080): the workbench opens directly with no welcome page;
// a missing core or a core with no terminals is explained in place inside the work area
// without blocking the sidebar, Settings, or account entries.

export type EmptyWorkKind = "noCore" | "noTerminals";

const COPY: Record<
  EmptyWorkKind,
  {
    readonly title: string;
    readonly detail: string;
    readonly primary: string;
    readonly secondary?: string;
  }
> = {
  noCore: {
    title: "herdr-core not found",
    detail:
      "Sigo looks for the default core at ~/.local/state/herdr/core.sock. Start herdr-core, or choose another core in Settings.",
    primary: "Find again",
    secondary: "Choose core in Settings",
  },
  noTerminals: {
    title: "No terminals yet",
    detail: "Terminals run on this computer and keep running when you close Sigo.",
    primary: "New terminal",
  },
};

const REMOTE_NO_TERMINALS_DETAIL =
  "Terminals run on that computer and keep running when you close Sigo.";

export interface EmptyWorkAreaProps {
  readonly kind: EmptyWorkKind;
  /** Whether the work area belongs to this local computer (defaults to true). Remote computers avoid claiming terminals run "on this computer". */
  readonly local?: boolean;
  readonly onPrimary: () => void;
  readonly onSecondary?: () => void;
  readonly primaryDisabled?: boolean;
}

/** Centered empty-work-area state (`herdr-core not found` or `No terminals yet`). */
export function EmptyWorkArea({
  kind,
  local = true,
  onPrimary,
  onSecondary,
  primaryDisabled = false,
}: EmptyWorkAreaProps) {
  const copy = COPY[kind];
  const detail = kind === "noTerminals" && !local ? REMOTE_NO_TERMINALS_DETAIL : copy.detail;
  return (
    <section
      aria-label={copy.title}
      data-slot="empty-work-area"
      data-kind={kind}
      className="grid flex-1 place-items-center p-8"
    >
      <div className="flex w-full max-w-105 flex-col items-center gap-1.5 text-center">
        <h2 className="m-0 text-body-lg font-semibold text-fg">{copy.title}</h2>
        <p className="m-0 text-body leading-5 text-fg-muted">{detail}</p>
        <div className="mt-3.5 flex items-center gap-2">
          <Button
            type="button"
            variant="accent"
            size="small"
            className="h-7 px-3.5 font-semibold"
            disabled={primaryDisabled}
            onClick={onPrimary}
          >
            {copy.primary}
          </Button>
          {copy.secondary && onSecondary && (
            <Button
              type="button"
              variant="secondary"
              size="small"
              className="h-7 px-3.5"
              onClick={onSecondary}
            >
              {copy.secondary}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
