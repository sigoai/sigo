import type { CliSubscriptionKind, ListedModelProviderId } from "@sigo/model-access/contract";
import {
  MODELS_PAGE_QUICK_PICKS,
  READINESS_DOT_CLASSES,
  type AddProviderMarkId,
  type ModelsPageQuickPick,
  type ReadinessTone,
} from "@sigo/model-access/headless";
import { ChevronRight, Plus } from "lucide-react";

import { cn } from "../../ui/index.ts";
import { ProviderMarkIcon, ProviderMarkTile } from "../bots/add-provider/provider-marks.tsx";

export interface ModelsProviderRowAction {
  readonly kind: "sign_in" | "replace_key" | "add_credit";
  readonly label: string;
  readonly primary: boolean;
  readonly url?: string | undefined;
}

export interface ModelsProviderRowView {
  readonly id: string;
  readonly kind: "coding_plan" | "api_key";
  readonly markId: AddProviderMarkId;
  readonly name: string;
  readonly kindLabel: "Coding plan" | "API key";
  readonly statusLabel: string;
  readonly tone: ReadinessTone;
  readonly meta: string;
  readonly action?: ModelsProviderRowAction | undefined;
  readonly credentialId?: string | undefined;
  readonly providerId?: ListedModelProviderId | undefined;
  readonly codingPlan?: CliSubscriptionKind | undefined;
}

export interface ModelsComputerSectionView {
  readonly environmentId: string;
  readonly displayName: string;
  readonly online: boolean;
  readonly rows: readonly ModelsProviderRowView[];
  readonly bareMessage: string;
}

export interface ModelsSettingsPageViewProps {
  readonly isEmpty: boolean;
  readonly computers: readonly ModelsComputerSectionView[];
  readonly loading?: boolean | undefined;
  readonly errorMessage?: string | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onOpenAddProvider: (environmentId?: string) => void;
  readonly onQuickPick: (pick: ModelsPageQuickPick) => void;
  readonly onSelectRow: (environmentId: string, row: ModelsProviderRowView) => void;
  readonly onRowAction: (
    environmentId: string,
    row: ModelsProviderRowView,
    action: ModelsProviderRowAction,
  ) => void;
}

function statusTextClass(tone: ReadinessTone): string {
  if (tone === "danger") return "font-medium text-danger";
  if (tone === "attention") return "font-medium text-status-attention";
  return "text-fg-muted";
}

/**
 * Pure presentation surface for Settings › Models (`DeskModels.dc.html`, Decision 0132).
 * Shared between the live Settings dialog and the Component Gallery.
 */
export function ModelsSettingsPageView({
  isEmpty,
  computers,
  loading = false,
  errorMessage,
  onRetry,
  onOpenAddProvider,
  onQuickPick,
  onSelectRow,
  onRowAction,
}: ModelsSettingsPageViewProps) {
  return (
    <div data-slot="models-settings-page" className="flex flex-col gap-5.5 text-body text-fg">
      <p className="m-0 leading-4.75 text-fg-muted">
        Bots think with a coding plan you already pay for or with your own API key. Keys stay
        encrypted on the computer you add them to and go only to the provider. Sigo doesn’t sell
        model usage.
      </p>

      {loading && (
        <p
          role="status"
          className="m-0 rounded-card bg-fill-regular px-4 py-3.5 text-label text-fg-muted"
        >
          Checking connected models…
        </p>
      )}

      {!loading && errorMessage && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-card bg-fill-regular px-4 py-3.5 text-label text-fg-muted"
        >
          <span>{errorMessage}</span>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex h-6.5 flex-none cursor-pointer items-center rounded-capsule border-0 bg-surface-popover px-3 text-label font-medium text-fg shadow-rest ring-1 ring-line-hair hover:bg-fill-hover"
            >
              Try again
            </button>
          )}
        </div>
      )}

      {!loading && !errorMessage && isEmpty && (
        <section
          aria-label="Get started"
          data-slot="models-empty-state"
          className="flex flex-col items-center gap-3 rounded-card bg-fill-regular px-6 py-7 text-center"
        >
          <h2 className="m-0 text-body-lg leading-5 font-bold text-fg">
            Connect a model so your Bots can answer
          </h2>
          <p className="m-0 max-w-110 leading-4.75 text-fg-muted">
            Sign in to Claude Code or Codex if you have a plan, or paste an API key. It takes under
            a minute.
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            {MODELS_PAGE_QUICK_PICKS.map((pick) => (
              <button
                key={`${pick.kind}:${pick.id}`}
                type="button"
                data-slot="models-quick-pick"
                data-pick-id={pick.id}
                onClick={() => onQuickPick(pick)}
                className="inline-flex h-7.5 cursor-pointer items-center gap-2 rounded-capsule border-0 bg-surface-popover px-3 text-label font-medium text-fg shadow-rest ring-1 ring-line-hair transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
              >
                <ProviderMarkIcon markId={pick.markId} className="size-3.5" />
                {pick.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            data-slot="models-empty-add-provider"
            onClick={() => onOpenAddProvider()}
            className="inline-flex h-8 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-accent px-4 text-body font-semibold text-fg-on-accent transition-opacity outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            Add provider
          </button>
        </section>
      )}

      {!loading &&
        !errorMessage &&
        !isEmpty &&
        computers.map((computer) => (
          <section
            key={computer.environmentId}
            aria-label={computer.displayName}
            data-slot="models-computer-section"
            data-environment-id={computer.environmentId}
            data-online={computer.online ? "true" : "false"}
            className="flex flex-col gap-2"
          >
            <header className="flex items-center gap-2 pr-1 pl-3">
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.75 flex-none rounded-capsule",
                  computer.online
                    ? "bg-status-done"
                    : "ring-[0.09375rem] ring-fg-subtle ring-inset",
                )}
              />
              <h2 className="m-0 flex-1 text-label font-semibold text-fg-muted">
                {computer.displayName}
              </h2>
              {computer.online && (
                <button
                  type="button"
                  data-slot="models-computer-add"
                  onClick={() => onOpenAddProvider(computer.environmentId)}
                  className="inline-flex h-7 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-fill-regular px-3 text-label font-medium text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
                >
                  <Plus aria-hidden="true" className="size-3" />
                  Add provider
                </button>
              )}
            </header>

            <div className="overflow-hidden rounded-card bg-fill-regular">
              {computer.rows.length > 0 ? (
                computer.rows.map((row, index) => {
                  const rowClickable = row.kind === "api_key" && row.credentialId !== undefined;
                  const rowAction = row.action;
                  return (
                    <div
                      key={row.id}
                      data-slot="models-provider-row"
                      data-provider-kind={row.kind}
                      data-provider-id={row.providerId ?? row.codingPlan ?? row.id}
                      className={cn(
                        "flex min-h-15 items-center gap-3 py-2.5 pr-3 pl-3.5",
                        index > 0 && "border-t border-line-hair",
                      )}
                    >
                      {rowClickable ? (
                        <button
                          type="button"
                          data-slot="models-provider-row-trigger"
                          onClick={() => onSelectRow(computer.environmentId, row)}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 border-0 bg-transparent p-0 text-left text-body text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
                        >
                          <ProviderMarkTile markId={row.markId} label={row.name} decorative />
                          <span className="flex min-w-0 flex-1 flex-col gap-0.25">
                            <span className="flex items-center gap-2 font-semibold text-fg">
                              <span className="truncate">{row.name}</span>
                              <span className="inline-flex h-4.5 flex-none items-center rounded-capsule bg-fill-strong px-1.75 text-caption font-medium text-fg">
                                {row.kindLabel}
                              </span>
                            </span>
                            <span
                              className={cn(
                                "flex items-center gap-1.5 text-label",
                                statusTextClass(row.tone),
                              )}
                            >
                              <span
                                aria-hidden="true"
                                className={cn(
                                  "size-1.75 flex-none rounded-capsule",
                                  READINESS_DOT_CLASSES[row.tone],
                                )}
                              />
                              <span className="truncate">{row.statusLabel}</span>
                            </span>
                          </span>
                          {row.meta && (
                            <span className="flex-none text-label whitespace-nowrap text-fg-muted">
                              {row.meta}
                            </span>
                          )}
                        </button>
                      ) : (
                        <div className="flex min-w-0 flex-1 items-center gap-3">
                          <ProviderMarkTile markId={row.markId} label={row.name} />
                          <span className="flex min-w-0 flex-1 flex-col gap-0.25">
                            <span className="flex items-center gap-2 font-semibold text-fg">
                              <span className="truncate">{row.name}</span>
                              <span className="inline-flex h-4.5 flex-none items-center rounded-capsule bg-fill-strong px-1.75 text-caption font-medium text-fg">
                                {row.kindLabel}
                              </span>
                            </span>
                            <span
                              className={cn(
                                "flex items-center gap-1.5 text-label",
                                statusTextClass(row.tone),
                              )}
                            >
                              <span
                                aria-hidden="true"
                                className={cn(
                                  "size-1.75 flex-none rounded-capsule",
                                  READINESS_DOT_CLASSES[row.tone],
                                )}
                              />
                              <span className="truncate">{row.statusLabel}</span>
                            </span>
                          </span>
                          {row.meta && (
                            <span className="flex-none text-label whitespace-nowrap text-fg-muted">
                              {row.meta}
                            </span>
                          )}
                        </div>
                      )}

                      {rowAction &&
                        (rowAction.kind === "add_credit" && rowAction.url ? (
                          <a
                            href={rowAction.url}
                            target="_blank"
                            rel="noreferrer"
                            data-slot="models-provider-row-action"
                            className="inline-flex h-6.5 flex-none items-center rounded-capsule border-0 bg-surface-popover px-3 text-label font-medium text-fg no-underline shadow-rest ring-1 ring-line-hair transition-colors hover:bg-fill-hover"
                          >
                            {rowAction.label}
                          </a>
                        ) : (
                          <button
                            type="button"
                            data-slot="models-provider-row-action"
                            onClick={() => onRowAction(computer.environmentId, row, rowAction)}
                            className={cn(
                              "inline-flex h-6.5 flex-none cursor-pointer items-center rounded-capsule border-0 px-3 text-label transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                              rowAction.primary
                                ? "bg-accent font-semibold text-fg-on-accent hover:opacity-90"
                                : "bg-surface-popover font-medium text-fg shadow-rest ring-1 ring-line-hair hover:bg-fill-hover",
                            )}
                          >
                            {rowAction.label}
                          </button>
                        ))}

                      <ChevronRight
                        aria-hidden="true"
                        className="size-3 flex-none text-fg-subtle"
                      />
                    </div>
                  );
                })
              ) : (
                <p className="m-0 px-4 py-3.5 text-label leading-4.25 text-fg-muted">
                  {computer.bareMessage}
                </p>
              )}
            </div>
          </section>
        ))}

      <p className="-mt-2.5 mb-0 ml-3 text-label leading-4.25 text-fg-muted">
        Each Bot picks its model in its own settings. Routines use their Bot’s model.
      </p>
    </div>
  );
}
