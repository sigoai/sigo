import type { ByokProviderId, CliSubscriptionKind } from "@sigo/model-access/contract";
import {
  MODELS_PAGE_QUICK_PICKS,
  type AddProviderMarkId,
  type ModelsPageQuickPick,
} from "@sigo/model-access/headless";
import { Cloud, Plus } from "lucide-react";

import {
  Button,
  cn,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  Spinner,
} from "../../ui/index.ts";
import { LaptopIcon } from "../account/account-chrome.tsx";
import { ProviderMarkIcon } from "../bots/add-provider/provider-marks.tsx";
import { BOT_SETTINGS_TEXT_ACTION_CLASS } from "../bots/bot-settings-section.tsx";
import { AttentionRow, ProviderRow } from "./models-settings-view-rows.tsx";

export interface ModelsProviderRowAction {
  readonly kind: "sign_in" | "replace_key" | "add_credit";
  readonly label: string;
  readonly url?: string | undefined;
}

/** What is wrong with a provider and who it affects (decision 0165). */
export interface ModelsProviderProblem {
  readonly tone: "danger" | "attention";
  /** Full state for Needs attention: `Key rejected 5 min ago`. */
  readonly state: string;
  /** Short state the inventory row keeps: `Key rejected`. */
  readonly short: string;
  /** Who it affects: `Iris and Atlas can't answer`, or `no Bot uses it yet`. */
  readonly impact: string;
  /** Loud problems lead the page under Needs attention; a signed-out provider no Bot uses is not a warning. */
  readonly loud: boolean;
}

export interface ModelsProviderRowView {
  readonly id: string;
  readonly kind: "coding_plan" | "api_key";
  readonly markId: AddProviderMarkId;
  readonly name: string;
  /** Second-line detail when nothing is wrong: `Coding plan`, `API key · ••••4f2a · $12.40 left`. */
  readonly detail: string;
  /** `Used by Iris, Atlas`, or empty when no Bot uses it. */
  readonly usedBy: string;
  readonly problem?: ModelsProviderProblem | undefined;
  readonly action?: ModelsProviderRowAction | undefined;
  readonly credentialId?: string | undefined;
  readonly providerId?: ByokProviderId | undefined;
  readonly codingPlan?: CliSubscriptionKind | undefined;
}

export interface ModelsComputerSectionView {
  readonly environmentId: string;
  readonly name: string;
  /** Gray tag after the name: `This computer` or `Offline`, or empty. */
  readonly tag: string;
  readonly isCloud: boolean;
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

type RowHandlers = Pick<ModelsSettingsPageViewProps, "onSelectRow" | "onRowAction">;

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
        variant="primary"
        size="small"
        aria-haspopup="dialog"
        data-slot="models-empty-add-provider"
        onClick={() => onOpenAddProvider()}
        className="mt-2 px-3 font-semibold"
      >
        Add provider…
      </Button>
    </SettingsGroup>
  );
}

function ComputerSection({
  computer,
  onOpenAddProvider,
  onSelectRow,
  onRowAction,
}: RowHandlers &
  Pick<ModelsSettingsPageViewProps, "onOpenAddProvider"> & {
    computer: ModelsComputerSectionView;
  }) {
  return (
    <SettingsSection
      aria-label={computer.name}
      data-slot="models-computer-section"
      data-environment-id={computer.environmentId}
      data-online={computer.online ? "true" : "false"}
      title={
        <span className="flex items-center gap-2">
          {computer.isCloud ? (
            <Cloud aria-hidden="true" className="size-3.75 flex-none text-fg-muted" />
          ) : (
            <LaptopIcon size={15} className="flex-none text-fg-muted" />
          )}
          {computer.name}
          {computer.tag && (
            <span className="text-label font-normal text-fg-subtle">{computer.tag}</span>
          )}
        </span>
      }
      actions={
        computer.online && (
          <button
            type="button"
            aria-haspopup="dialog"
            data-slot="models-computer-add"
            onClick={() => onOpenAddProvider(computer.environmentId)}
            className={cn(
              BOT_SETTINGS_TEXT_ACTION_CLASS,
              "-mr-1.5 gap-1 rounded-inner px-1.5 font-medium",
            )}
          >
            <Plus aria-hidden="true" className="size-3" />
            Add provider
          </button>
        )
      }
    >
      {!computer.online ? (
        <p className="-mt-1 mb-0 text-label text-fg-subtle">{computer.bareMessage}</p>
      ) : (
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
            <SettingsRow
              label={<span className="text-label text-fg-muted">{computer.bareMessage}</span>}
            />
          )}
        </SettingsGroup>
      )}
    </SettingsSection>
  );
}

/**
 * Pure presentation surface for Settings › Models (`DeskModels.dc.html`, decisions 0132, 0164 and 0165): a Needs
 * attention group first when a provider stops a Bot from answering, then every computer's providers as compact rows.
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
  const attention = listed
    ? computers.flatMap((computer) =>
        computer.rows.filter((row) => row.problem?.loud).map((row) => ({ computer, row })),
      )
    : [];
  return (
    <div data-slot="models-settings-page" className="flex flex-col gap-9 text-body text-fg">
      <p className="m-0 -mb-4 text-fg-muted">
        Keys and sign-ins stay on the computer you add them on
      </p>

      {attention.length > 0 && (
        <SettingsSection title="Needs attention" data-slot="models-needs-attention">
          <SettingsGroup>
            {attention.map(({ computer, row }) => (
              <AttentionRow
                key={`${computer.environmentId}:${row.id}`}
                computer={computer}
                row={row}
                onRowAction={onRowAction}
              />
            ))}
          </SettingsGroup>
        </SettingsSection>
      )}

      {loading && (
        <SettingsGroup role="status">
          <SettingsRow
            leading={<Spinner className="size-3.5 text-fg-subtle" />}
            label={<span className="text-label text-fg-muted">Checking connected models…</span>}
          />
        </SettingsGroup>
      )}

      {failed && (
        <SettingsGroup role="alert">
          <SettingsRow
            label={<span className="text-danger">{errorMessage}</span>}
            description="Check that it's online, then try again"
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
    </div>
  );
}
