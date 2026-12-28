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
  newBotMeans,
  resolveNewBotCreateDisabledReason,
  resolveNewBotRuntimeChoice,
  type NewBotRuntimeChoice,
} from "@sigo/cloud-environments/headless";
import { autoPickedCodingPlan, type CodingCliChoice } from "@sigo/model-access/contract";
import { defaultAgentOptionId } from "@sigo/model-access/headless";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState, type KeyboardEvent, type ReactNode } from "react";

import {
  BotAvatar as BotAvatarView,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  toast,
} from "../../ui/index.ts";
import { useCloudUsage, useProvisionCloudEnvironment } from "../cloud/cloud-api.ts";
import { isApple } from "../keyboard/shortcuts.ts";
import { settingsLink } from "../settings/settings-links.ts";
import { BotSettingsChoice } from "./bot-settings-section.tsx";
import { useCreateBotMutation } from "./bots-api.ts";
import { useModelAccessMutations, useModelAccessOverview } from "./model-access-api.ts";
import { NewBotModelRow, newBotModelChoices } from "./new-bot-model-row.tsx";
import { NewBotRow } from "./new-bot-row.tsx";

export function toBotAgentDriver(choice: CodingCliChoice): BotAgentDriver {
  if (choice === "codex") return "codex";
  if (choice === "opencode") return "opencode";
  return "claude-code";
}

export interface NewBotDialogViewProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly draft: {
    readonly name: string;
    readonly avatar: BotAvatar;
    readonly runtime: BotRuntimeTarget;
    readonly onNameChange: (name: string) => void;
    readonly onSwapAvatar: () => void;
    readonly onRuntimeChange: (runtime: BotRuntimeTarget) => void;
  };
  readonly computer: { readonly name: string; readonly online: boolean };
  readonly runtimeChoice: NewBotRuntimeChoice;
  /** Whether there is an account, which the Cloud computer belongs to. */
  readonly cloudOffered: boolean;
  /** `Model`, for a computer whose plans and keys are known. */
  readonly modelRow?: ReactNode | undefined;
  /** How the sentence below the rows names the model; undefined while nothing is chosen. */
  readonly modelMeans?: string | undefined;
  readonly submit: {
    readonly pending: boolean;
    /** Why the last try made no Bot. */
    readonly problem?: string | undefined;
    readonly isApplePlatform: boolean;
    readonly onSubmit: () => void;
  };
  /** Opens the plans, from a Cloud computer that is not in the plan. */
  readonly onSeePlans: () => void;
  readonly closeOnRouteChange?: boolean | undefined;
}

/**
 * New Bot (DeskBotNew board, decisions 0052 and 0225): a name to type, and two rows that are already answered. One
 * sentence says what they mean.
 */
export function NewBotDialogView(props: NewBotDialogViewProps) {
  const { open, onOpenChange, draft, computer, runtimeChoice, modelRow, submit, onSeePlans } =
    props;
  const nameId = useId();
  const disabledReason = resolveNewBotCreateDisabledReason({
    name: draft.name,
    runtime: draft.runtime,
    choice: runtimeChoice,
  });
  const createDisabled = submit.pending || disabledReason !== undefined;
  const { cloud } = runtimeChoice;

  function onDialogKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.key === "Enter" &&
      (submit.isApplePlatform ? event.metaKey : event.ctrlKey) &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      if (!createDisabled) submit.onSubmit();
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      closeOnRouteChange={props.closeOnRouteChange ?? true}
    >
      <DialogContent
        data-slot="new-bot-dialog"
        size="default"
        showCloseButton={false}
        onKeyDown={onDialogKeyDown}
        className="gap-0 p-6"
      >
        <DialogHeader className="mb-0 gap-1 p-0 text-left">
          <DialogTitle className="text-title font-semibold text-fg">New Bot</DialogTitle>
          <DialogDescription className="text-body text-fg-muted">
            It works on its own and asks you when it needs a decision.
          </DialogDescription>
        </DialogHeader>

        <div className="mt-5 flex flex-col gap-1.5">
          <label htmlFor={nameId} className="text-label font-medium text-fg-muted">
            Name
          </label>
          <div className="flex h-9 items-center gap-2 rounded-row bg-fill-faint pr-3 pl-2 ring-1 ring-line-well ring-inset focus-within:ring-2 focus-within:ring-line-focus">
            <button
              type="button"
              aria-label="Change avatar"
              title="Change avatar"
              data-slot="change-avatar-button"
              onClick={draft.onSwapAvatar}
              className="grid size-6 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              <BotAvatarView seed={draft.avatar.seed} tone={draft.avatar.tone} size="xs" />
            </button>
            <input
              id={nameId}
              type="text"
              value={draft.name}
              onChange={(event) => draft.onNameChange(event.target.value)}
              placeholder="Name your Bot"
              autoFocus
              className="min-w-0 flex-1 border-0 bg-transparent p-0 text-body text-fg outline-none placeholder:text-fg-subtle"
            />
          </div>
        </div>

        <div className="mt-3 flex flex-col rounded-row bg-fill-faint ring-1 ring-line-well ring-inset">
          <NewBotRow
            title="Computer"
            slot="new-bot-place"
            value={draft.runtime === "local" ? computer.name : cloud.title}
          >
            <DropdownMenuRadioGroup
              value={draft.runtime}
              onValueChange={(value) => draft.onRuntimeChange(value === "cloud" ? value : "local")}
            >
              <DropdownMenuRadioItem value="local">
                <BotSettingsChoice
                  name={computer.name}
                  note={computer.online ? "While it is awake" : "Offline"}
                />
              </DropdownMenuRadioItem>
              {props.cloudOffered && (
                <DropdownMenuRadioItem value="cloud" disabled={cloud.locked}>
                  <BotSettingsChoice
                    name={cloud.title}
                    note={cloud.locked ? cloud.note : "Always on"}
                  />
                </DropdownMenuRadioItem>
              )}
            </DropdownMenuRadioGroup>
            {props.cloudOffered && cloud.upgradeLabel && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem data-slot="new-bot-upgrade-link" onSelect={onSeePlans}>
                  {cloud.upgradeLabel}…
                </DropdownMenuItem>
              </>
            )}
          </NewBotRow>
          {modelRow}
        </div>
        <p data-slot="new-bot-means" className="m-0 mt-2 text-label text-fg-subtle">
          {newBotMeans({
            name: draft.name,
            runtime: draft.runtime,
            computer,
            choice: runtimeChoice,
            ...(modelRow !== undefined && { model: { means: props.modelMeans } }),
          })}
        </p>
        {submit.problem !== undefined && (
          <p role="alert" className="m-0 mt-5 text-label text-danger">
            {submit.problem}
          </p>
        )}

        <footer className="mt-6 flex items-center justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={createDisabled}
            onClick={submit.onSubmit}
            className="min-w-32"
          >
            <span>{submit.pending ? "Creating…" : "Create Bot"}</span>
            {!submit.pending && (
              <kbd aria-hidden="true" className="font-sans text-label font-normal opacity-60">
                {submit.isApplePlatform ? "⌘⏎" : "Ctrl+⏎"}
              </kbd>
            )}
          </Button>
        </footer>
      </DialogContent>
    </Dialog>
  );
}

/**
 * New Bot with its data (DeskBotNew board, decision 0052).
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
  // Host daemon gives a new Bot the first Ready coding plan on its computer (ADR-0057).
  const autoPicked = autoPickedCodingPlan(modelOverview.data?.codingPlans ?? []);
  const autoValue = autoPicked && `plan:${autoPicked.codingPlan}`;
  const modelChoices = newBotModelChoices(modelOverview.data);
  const navigate = useNavigate();
  const modelAccess = useModelAccessMutations(environmentId);

  const runtimeChoice = resolveNewBotRuntimeChoice({
    hasOnlineLocal: localOnline,
    computerName,
    cloudUsage: cloudUsage.data,
  });

  const [name, setName] = useState(DEFAULT_NEW_BOT_NAME);
  const [avatar, setAvatar] = useState<BotAvatar>(DEFAULT_NEW_BOT_AVATAR);
  const [selectedRuntime, setSelectedRuntime] = useState<BotRuntimeTarget | null>(null);
  const [chosenModel, setChosenModel] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [wasOpen, setWasOpen] = useState(open);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setName(DEFAULT_NEW_BOT_NAME);
      setAvatar(DEFAULT_NEW_BOT_AVATAR);
      setSelectedRuntime(null);
      setChosenModel(undefined);
      setProblem(undefined);
    }
  }

  const runtime: BotRuntimeTarget = selectedRuntime ?? runtimeChoice.defaultRuntime;
  const createBot = useCreateBotMutation(environmentId);
  const submitting = createBot.isPending || provisionCloud.isPending;
  const model = modelChoices.find(({ value }) => value === (chosenModel ?? autoValue));

  async function submit() {
    const disabledReason = resolveNewBotCreateDisabledReason({
      name,
      runtime,
      choice: runtimeChoice,
    });
    if (submitting) return;
    setProblem(disabledReason);
    if (disabledReason !== undefined) return;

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
          setProblem(
            `${name.trim()} was not created. The Cloud computer did not start. Try again.`,
          );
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
          if (runtime === "local" && model && model.value !== autoValue) {
            // `onCreated` may unmount this dialog, which would drop `mutate` callbacks.
            modelAccess.updateSlots
              .mutateAsync({ botId: created.bot.id, brain: model.target })
              .catch(() => toast.error("Could not change the Bot model."));
          }
          onCreated(created.bot);
        },
        onError() {
          setProblem(`${name.trim()} was not created. Try again.`);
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
      computer={{ name: computerName, online: localOnline }}
      runtimeChoice={runtimeChoice}
      cloudOffered={cloudUsage.signedIn}
      submit={{
        pending: submitting,
        problem,
        isApplePlatform: isApple,
        onSubmit: () => void submit(),
      }}
      onSeePlans={() => {
        onOpenChange(false);
        void navigate(settingsLink("plan"));
      }}
      modelMeans={model?.means}
      modelRow={
        runtime === "local" ? (
          <NewBotModelRow
            environmentId={environmentId}
            choices={modelChoices}
            chosen={model}
            onChoose={setChosenModel}
          />
        ) : undefined
      }
    />
  );
}
