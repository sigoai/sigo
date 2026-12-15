import type { ByokProviderId, CliSubscriptionKind } from "@sigo/model-access/contract";
import {
  MODELS_PAGE_QUICK_PICKS,
  READINESS_DOT_CLASSES,
  type AddProviderMarkId,
  type ModelsPageQuickPick,
  type ReadinessTone,
} from "@sigo/model-access/headless";
import { ChevronRight, Plus } from "lucide-react";

import {
  Button,
  cn,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  Spinner,
} from "../../ui/index.ts";
import { ProviderMarkIcon } from "../bots/add-provider/provider-marks.tsx";
import {
  BOT_SETTINGS_FIX_ACTION_CLASS,
  BOT_SETTINGS_TEXT_ACTION_CLASS,
} from "../bots/bot-settings-section.tsx";

export interface ModelsProviderRowAction {
  readonly kind: "sign_in" | "replace_key" | "add_credit";
  readonly label: string;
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
  readonly providerId?: ByokProviderId | undefined;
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

/** Row geometry of `SettingsRow` (decision 0140): 44px, content and divider 12px in from both edges. */
const ROW_CLASS =
  "flex min-h-row-comfy items-center gap-3 px-3 py-2 not-first:mx-3 not-first:border-t not-first:border-line-hair not-first:px-0";

function statusTextClass(tone: ReadinessTone): string {
  if (tone === "danger") return "text-danger";
  if (tone === "attention") return "text-status-attention";
  return "text-fg-muted";
}

/** Bare mark, name, then "kind · status" on one line and who uses it (DeskModels row). */
function ProviderRowContent({ row }: { row: ModelsProviderRowView }) {
  return (
    <>
      <ProviderMarkIcon markId={row.markId} className="size-3.75 text-fg" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-body text-fg">{row.name}</span>
        <span className="flex min-w-0 items-center gap-1.5 text-label whitespace-nowrap text-fg-muted">
          <span
            aria-hidden="true"
            className={cn("size-1.75 flex-none rounded-capsule", READINESS_DOT_CLASSES[row.tone])}
          />
          <span className="truncate">
            {row.kindLabel} · <span className={statusTextClass(row.tone)}>{row.statusLabel}</span>
          </span>
        </span>
      </span>
      {row.meta && (
        <span className="flex-none text-label whitespace-nowrap text-fg-muted">{row.meta}</span>
      )}
    </>
  );
}

function ProviderRow({
  environmentId,
  row,
  onSelectRow,
  onRowAction,
}: {
  environmentId: string;
  row: ModelsProviderRowView;
  onSelectRow: ModelsSettingsPageViewProps["onSelectRow"];
  onRowAction: ModelsSettingsPageViewProps["onRowAction"];
}) {
  const rowAction = row.action;
  return (
    <div
      data-slot="models-provider-row"
      data-provider-kind={row.kind}
      data-provider-id={row.providerId ?? row.codingPlan ?? row.id}
      className={ROW_CLASS}
    >
      {row.kind === "api_key" && row.credentialId !== undefined ? (
        <button
          type="button"
          data-slot="models-provider-row-trigger"
          onClick={() => onSelectRow(environmentId, row)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-inner border-0 bg-transparent p-0 text-left outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <ProviderRowContent row={row} />
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <ProviderRowContent row={row} />
        </div>
      )}
      {rowAction &&
        (rowAction.kind === "add_credit" && rowAction.url ? (
          <a
            href={rowAction.url}
            target="_blank"
            rel="noreferrer"
            data-slot="models-provider-row-action"
            className={BOT_SETTINGS_FIX_ACTION_CLASS}
          >
            {rowAction.label}
          </a>
        ) : (
          <button
            type="button"
            data-slot="models-provider-row-action"
            onClick={() => onRowAction(environmentId, row, rowAction)}
            className={BOT_SETTINGS_FIX_ACTION_CLASS}
          >
            {rowAction.label}
          </button>
        ))}
      <ChevronRight aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
    </div>
  );
}

function ModelsEmptyState({
  onOpenAddProvider,
  onQuickPick,
}: Pick<ModelsSettingsPageViewProps, "onOpenAddProvider" | "onQuickPick">) {
  return (
    <SettingsGroup
      role="region"
      aria-label="Get started"
      data-slot="models-empty-state"
      className="items-center gap-1.5 px-6 py-7 text-center"
    >
      <h2 className="m-0 text-body-lg font-semibold text-fg">
        Connect a model so your Bots can answer
      </h2>
      <p className="m-0 max-w-110 text-label text-fg-muted">
        Sign in to Claude Code or Codex if you have a plan, or paste an API key. It takes under a
        minute.
      </p>
      <div className="mt-2.5 flex flex-wrap justify-center gap-2">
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
      <Button
        type="button"
        variant="accent"
        size="small"
        data-slot="models-empty-add-provider"
        onClick={() => onOpenAddProvider()}
        className="mt-2 px-3 font-semibold"
      >
        Add provider
      </Button>
    </SettingsGroup>
  );
}

function ComputerSection({
  computer,
  onOpenAddProvider,
  onSelectRow,
  onRowAction,
}: Pick<ModelsSettingsPageViewProps, "onOpenAddProvider" | "onSelectRow" | "onRowAction"> & {
  computer: ModelsComputerSectionView;
}) {
  return (
    <SettingsSection
      aria-label={computer.displayName}
      data-slot="models-computer-section"
      data-environment-id={computer.environmentId}
      data-online={computer.online ? "true" : "false"}
      title={
        <span className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className={cn(
              "size-1.75 flex-none rounded-capsule",
              computer.online ? "bg-status-done" : "border border-fg-subtle",
            )}
          />
          {computer.displayName}
        </span>
      }
      actions={
        computer.online && (
          <button
            type="button"
            data-slot="models-computer-add"
            onClick={() => onOpenAddProvider(computer.environmentId)}
            className={cn(BOT_SETTINGS_TEXT_ACTION_CLASS, "gap-1")}
          >
            <Plus aria-hidden="true" className="size-3" />
            Add provider
          </button>
        )
      }
    >
      <SettingsGroup>
        {computer.rows.length > 0 ? (
          computer.rows.map((row) => (
            <ProviderRow
              key={row.id}
              environmentId={computer.environmentId}
              row={row}
              onSelectRow={onSelectRow}
              onRowAction={onRowAction}
            />
          ))
        ) : (
          <p className="m-0 flex min-h-row-comfy items-center px-3 py-2 text-label text-fg-muted">
            {computer.bareMessage}
          </p>
        )}
      </SettingsGroup>
    </SettingsSection>
  );
}

/**
 * Pure presentation surface for Settings › Models (`DeskModels.dc.html`, decisions 0132 and 0140).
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
  const failed = !loading && errorMessage !== undefined;
  const listed = !loading && !failed && !isEmpty;
  return (
    <div data-slot="models-settings-page" className="flex flex-col gap-6 text-body text-fg">
      <p className="m-0 px-3 text-fg-muted">
        Bots use a coding plan you pay for or your own API key. Keys stay encrypted on their
        computer.
      </p>

      {loading && (
        <SettingsGroup role="status">
          <div className={ROW_CLASS}>
            <Spinner className="size-3.5 text-fg-subtle" />
            <span className="text-label text-fg-muted">Checking connected models…</span>
          </div>
        </SettingsGroup>
      )}

      {failed && (
        <SettingsGroup role="alert">
          <SettingsRow
            label={<span className="text-danger">{errorMessage}</span>}
            description="Check that it is online, then try again."
          >
            {onRetry && (
              <Button type="button" variant="secondary" size="small" onClick={onRetry}>
                Try again
              </Button>
            )}
          </SettingsRow>
        </SettingsGroup>
      )}

      {!loading && !failed && isEmpty && (
        <ModelsEmptyState onOpenAddProvider={onOpenAddProvider} onQuickPick={onQuickPick} />
      )}

      {listed &&
        computers.map((computer) => (
          <ComputerSection
            key={computer.environmentId}
            computer={computer}
            onOpenAddProvider={onOpenAddProvider}
            onSelectRow={onSelectRow}
            onRowAction={onRowAction}
          />
        ))}

      {listed && (
        <p className="-mt-4 mb-0 px-3 text-label text-fg-subtle">
          Each Bot picks its model in its own settings. Routines use their Bot’s model.
        </p>
      )}
    </div>
  );
}
