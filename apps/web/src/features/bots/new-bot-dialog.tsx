import {
  DEFAULT_NEW_BOT_AVATAR,
  DEFAULT_NEW_BOT_NAME,
  buildNewBotCreateRequest,
  nextBotAvatar,
  type BotAgentDriver,
  type BotAvatar,
  type BotRuntimeTarget,
  type BotSummary,
} from "@sigo/bots/contract";
import {
  resolveNewBotCreateDisabledReason,
  resolveNewBotRuntimeChoice,
  type NewBotRuntimeChoice,
  type NewBotUpgradeLabel,
} from "@sigo/cloud-environments/headless";
import {
  autoPickedCodingPlan,
  codingPlanTarget,
  type CliSubscriptionKind,
  type CodingCliChoice,
} from "@sigo/model-access/contract";
import { defaultAgentOptionId } from "@sigo/model-access/headless";
import { Link } from "@tanstack/react-router";
import { Cloud, Laptop, RotateCw, X } from "lucide-react";
import { useId, useState, type KeyboardEvent, type ReactNode } from "react";

import {
  BotAvatar as BotAvatarView,
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  toast,
} from "../../ui/index.ts";
import { useCloudUsage, useProvisionCloudEnvironment } from "../cloud/cloud-api.ts";
import { isApple } from "../keyboard/shortcuts.ts";
import { settingsLink } from "../settings/settings-links.ts";
import { useCreateBotMutation } from "./bots-api.ts";
import { useModelAccessMutations, useModelAccessOverview } from "./model-access-api.ts";
import { NewBotModelRow } from "./new-bot-model-row.tsx";

export function toBotAgentDriver(choice: CodingCliChoice): BotAgentDriver {
  if (choice === "codex") return "codex";
  if (choice === "opencode") return "opencode";
  return "claude-code";
}

export interface NewBotDraftProps {
  readonly name: string;
  readonly avatar: BotAvatar;
  readonly runtime: BotRuntimeTarget;
  readonly onNameChange: (name: string) => void;
  readonly onSwapAvatar: () => void;
  readonly onRuntimeChange: (runtime: BotRuntimeTarget) => void;
}

export interface NewBotDialogViewProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly draft: NewBotDraftProps;
  readonly runtimeChoice: NewBotRuntimeChoice;
  readonly submit: {
    readonly pending: boolean;
    readonly isApplePlatform: boolean;
    readonly onSubmit: () => void;
  };
  readonly renderUpgradeLink?: ((label: NewBotUpgradeLabel) => ReactNode) | undefined;
  readonly modelRow?: ReactNode | undefined;
  readonly closeOnRouteChange?: boolean | undefined;
}

/**
 * Pure presentation of the single-screen New Bot creation dialog (DeskBotNew board, Decision 0052).
 * Renders only halftone avatar with swap action, Name input, Local / Cloud computer Runs on cards,
 * Close button, and primary Create button.
 */
export function NewBotDialogView({
  open,
  onOpenChange,
  draft,
  runtimeChoice,
  submit,
  renderUpgradeLink,
  modelRow,
  closeOnRouteChange = true,
}: NewBotDialogViewProps) {
  const cloudLabelId = useId();
  const cloudDescId = useId();
  const disabledReason = resolveNewBotCreateDisabledReason({
    name: draft.name,
    runtime: draft.runtime,
    choice: runtimeChoice,
  });
  const createDisabled = submit.pending || disabledReason !== undefined;
  const { local, cloud } = runtimeChoice;

  function onDialogKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.key === "Enter" &&
      (submit.isApplePlatform ? event.metaKey : event.ctrlKey) &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      if (!createDisabled) {
        submit.onSubmit();
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} closeOnRouteChange={closeOnRouteChange}>
      <DialogContent
        data-slot="new-bot-dialog"
        size="default"
        showCloseButton={false}
        onKeyDown={onDialogKeyDown}
        className="gap-0 overflow-hidden p-0"
      >
        <DialogHeader className="mb-0 flex flex-row items-center gap-3 pt-4.5 pr-4 pb-1 pl-5.5 text-left">
          <DialogTitle className="flex-1 text-title font-semibold text-fg">New Bot</DialogTitle>
          <DialogDescription className="sr-only">
            Create a new Bot with a name, halftone avatar, and computer.
          </DialogDescription>
          <button
            type="button"
            aria-label="Close"
            onClick={() => onOpenChange(false)}
            className="grid size-7 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-fill-regular text-fg-subtle transition-colors outline-none hover:bg-fill-strong hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            <X aria-hidden="true" className="size-3.5" />
          </button>
        </DialogHeader>

        <div className="flex flex-col gap-4.5 px-5.5 pt-3 pb-4">
          {/* Halftone avatar + Name */}
          <div className="flex items-center gap-3">
            <div className="relative flex-none">
              <BotAvatarView seed={draft.avatar.seed} tone={draft.avatar.tone} size="md" />
              <button
                type="button"
                aria-label="Change avatar"
                title="Change avatar"
                data-slot="change-avatar-button"
                onClick={draft.onSwapAvatar}
                className="absolute -right-1.5 -bottom-1 grid size-5.5 cursor-pointer place-items-center rounded-capsule border-0 bg-surface-popover text-fg-muted shadow-rest ring-1 ring-line-hair transition-colors outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
              >
                <RotateCw aria-hidden="true" className="size-2.75" />
              </button>
            </div>
            <label className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-label text-fg-muted">Name</span>
              <input
                type="text"
                value={draft.name}
                onChange={(event) => draft.onNameChange(event.target.value)}
                placeholder="Name your Bot"
                autoFocus
                className="h-8.5 w-full rounded-capsule border border-transparent bg-fill-regular px-3.5 text-body text-fg transition-colors outline-none placeholder:text-fg-subtle focus-visible:border-line-well-focus"
              />
            </label>
          </div>

          {/* Runs on */}
          <div className="flex flex-col gap-1.5">
            <span className="text-label text-fg-muted">Runs on</span>
            <div role="radiogroup" aria-label="Runs on" className="grid grid-cols-2 gap-2">
              <button
                type="button"
                role="radio"
                aria-checked={draft.runtime === "local"}
                data-slot="bot-runtime-local-option"
                onClick={() => draft.onRuntimeChange("local")}
                className={cn(
                  "flex cursor-pointer flex-col gap-0.5 rounded-card border-0 px-3.5 py-3 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                  draft.runtime === "local"
                    ? "bg-fill-selected text-fg ring-2 ring-accent"
                    : "bg-fill-regular text-fg hover:bg-fill-hover",
                )}
              >
                <span className="flex items-center gap-2">
                  <Laptop aria-hidden="true" className="size-3.5 flex-none" />
                  <span className="flex-1 text-body font-semibold">{local.title}</span>
                </span>
                <span className="text-label text-fg-muted">{local.description}</span>
                <span data-slot="bot-runtime-local-note" className="text-label text-fg-subtle">
                  {local.note}
                </span>
              </button>

              {/* Wrapper keeps the radio button and upgrade link as siblings to avoid nested interactive elements. */}
              <div
                className={cn(
                  "relative flex flex-col gap-0.5 rounded-card px-3.5 py-3 text-left transition-colors",
                  draft.runtime === "cloud"
                    ? "bg-fill-selected text-fg ring-2 ring-accent"
                    : cloud.locked
                      ? "bg-fill-regular text-fg-muted"
                      : "bg-fill-regular text-fg hover:bg-fill-hover",
                )}
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={draft.runtime === "cloud"}
                  aria-disabled={cloud.locked}
                  disabled={cloud.locked}
                  aria-labelledby={cloudLabelId}
                  aria-describedby={cloudDescId}
                  data-slot="bot-runtime-cloud-option"
                  data-exhausted={cloud.locked ? "true" : "false"}
                  onClick={() => draft.onRuntimeChange("cloud")}
                  className="absolute inset-0 z-10 cursor-pointer rounded-card border-0 bg-transparent outline-none focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default"
                />
                <span className="flex items-center gap-2">
                  <Cloud aria-hidden="true" className="size-3.5 flex-none" />
                  <span id={cloudLabelId} className="flex-1 text-body font-semibold">
                    {cloud.title}
                  </span>
                  {cloud.upgradeLabel &&
                    (renderUpgradeLink ? (
                      renderUpgradeLink(cloud.upgradeLabel)
                    ) : (
                      <span
                        data-slot="new-bot-upgrade-link"
                        className="relative z-20 flex-none text-label font-medium whitespace-nowrap text-accent underline underline-offset-2"
                      >
                        {cloud.upgradeLabel}
                      </span>
                    ))}
                </span>
                <span id={cloudDescId} className="flex flex-col gap-0.5">
                  <span className="text-label text-fg-muted">{cloud.description}</span>
                  <span
                    data-slot="bot-runtime-cloud-quota"
                    className={cn(
                      "text-label",
                      cloud.noteTone === "muted" ? "text-fg-muted" : "text-fg-subtle",
                    )}
                  >
                    {cloud.note}
                  </span>
                </span>
              </div>
            </div>
          </div>

          {modelRow}
        </div>

        <footer className="flex items-center justify-end px-5.5 pt-1 pb-4.5">
          <Button
            type="button"
            variant="primary"
            size="regular"
            disabled={createDisabled}
            onClick={submit.onSubmit}
            className="h-8 gap-1.5 px-4 font-semibold"
          >
            <span>{submit.pending ? "Creating…" : "Create"}</span>
            <kbd className="font-sans text-caption font-normal opacity-75">
              {submit.isApplePlatform ? "⌘⏎" : "Ctrl+⏎"}
            </kbd>
          </Button>
        </footer>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Connected single-screen New Bot creation dialog (DeskBotNew board, Decision 0052).
 * Queries live cloud daily quota and local coding CLI detection, submits a blank Bot with the
 * recommended local agent driver, and hands the created Bot to `onCreated`. The caller closes the
 * dialog and opens the Bot's first-message conversation, because Web and Desktop route differently.
 */
export function NewBotDialog({
  open,
  onOpenChange,
  environmentId,
  computerName,
  localOnline = true,
  tab,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  environmentId: string;
  computerName: string;
  localOnline?: boolean | undefined;
  /**
   * Set when a Desktop Web tab's route owns the dialog: route changes do not close it, and it keeps
   * its draft while the tab is hidden.
   */
  tab?: { readonly active: boolean } | undefined;
  onCreated: (bot: BotSummary) => void;
}) {
  const cloudUsage = useCloudUsage();
  const provisionCloud = useProvisionCloudEnvironment();
  const modelOverview = useModelAccessOverview(environmentId, undefined, open);
  const detectedClis = modelOverview.data?.detectedClis ?? [];
  const recommendedChoice = defaultAgentOptionId(detectedClis);
  const codingPlans = modelOverview.data?.codingPlans ?? [];
  // Host daemon gives a new Bot the first Ready coding plan on its computer (ADR-0057).
  const autoPicked = autoPickedCodingPlan(codingPlans);
  const modelAccess = useModelAccessMutations(environmentId);

  const runtimeChoice = resolveNewBotRuntimeChoice({
    hasOnlineLocal: localOnline,
    computerName,
    cloudUsage: cloudUsage.data,
  });

  const [name, setName] = useState(DEFAULT_NEW_BOT_NAME);
  const [avatar, setAvatar] = useState<BotAvatar>(DEFAULT_NEW_BOT_AVATAR);
  const [selectedRuntime, setSelectedRuntime] = useState<BotRuntimeTarget | null>(null);
  const [chosenPlan, setChosenPlan] = useState<CliSubscriptionKind | null>(null);
  const [wasOpen, setWasOpen] = useState(open);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setName(DEFAULT_NEW_BOT_NAME);
      setAvatar(DEFAULT_NEW_BOT_AVATAR);
      setSelectedRuntime(null);
      setChosenPlan(null);
    }
  }

  const runtime: BotRuntimeTarget = selectedRuntime ?? runtimeChoice.defaultRuntime;
  const createBot = useCreateBotMutation(environmentId);
  const submitting = createBot.isPending || provisionCloud.isPending;

  async function submit() {
    const disabledReason = resolveNewBotCreateDisabledReason({
      name,
      runtime,
      choice: runtimeChoice,
    });
    if (submitting || disabledReason !== undefined) {
      if (runtime === "cloud" && runtimeChoice.cloud.locked && disabledReason) {
        toast.error(disabledReason);
      }
      return;
    }

    let targetEnvironmentId: string | undefined;
    if (runtime === "cloud" && cloudUsage.signedIn) {
      const existingCloud = cloudUsage.data?.environments[0];
      if (existingCloud) {
        targetEnvironmentId = existingCloud.environmentId;
      } else {
        try {
          const provisioned = await provisionCloud.mutateAsync({ name: "Cloud computer" });
          targetEnvironmentId = provisioned.environmentId;
        } catch {
          toast.error("Could not provision a cloud computer. Please try again.");
          return;
        }
      }
    }

    createBot.mutate(
      {
        ...buildNewBotCreateRequest({
          name,
          avatar,
          runtime,
          agentDriver: toBotAgentDriver(recommendedChoice),
        }),
        ...(targetEnvironmentId !== undefined && { targetEnvironmentId }),
      },
      {
        onSuccess(created) {
          if (runtime === "local" && chosenPlan !== null && chosenPlan !== autoPicked?.codingPlan) {
            // `onCreated` may unmount this dialog, which would drop `mutate` callbacks.
            modelAccess.updateSlots
              .mutateAsync({ botId: created.bot.id, brain: codingPlanTarget(chosenPlan) })
              .catch(() => toast.error("Could not change the Bot model."));
          }
          onCreated(created.bot);
        },
        onError() {
          toast.error("Could not create Bot. Please try again.");
        },
      },
    );
  }

  return (
    <NewBotDialogView
      open={open && (tab?.active ?? true)}
      closeOnRouteChange={!tab}
      onOpenChange={onOpenChange}
      draft={{
        name,
        avatar,
        runtime,
        onNameChange: setName,
        onSwapAvatar: () => setAvatar((current) => nextBotAvatar(current)),
        onRuntimeChange: setSelectedRuntime,
      }}
      runtimeChoice={runtimeChoice}
      submit={{
        pending: submitting,
        isApplePlatform: isApple,
        onSubmit: () => void submit(),
      }}
      renderUpgradeLink={(label) => (
        <Link
          {...settingsLink("plan")}
          onClick={() => onOpenChange(false)}
          data-slot="new-bot-upgrade-link"
          className="relative z-20 flex-none text-label font-medium whitespace-nowrap text-accent! underline underline-offset-2 focus-visible:rounded-inner focus-visible:outline-2 focus-visible:outline-line-focus"
        >
          {label}
        </Link>
      )}
      modelRow={
        runtime === "local" ? (
          <NewBotModelRow
            environmentId={environmentId}
            codingPlans={codingPlans}
            autoPicked={autoPicked}
            chosen={chosenPlan}
            computerLabel={computerName}
            onChoose={setChosenPlan}
          />
        ) : undefined
      }
    />
  );
}
