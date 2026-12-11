import {
  nextBotAvatar,
  type BotAgentDriver,
  type BotAvatar,
  type BotRuntimeTarget,
  type CreateBotRequest,
} from "@sigo/bots/contract";
import {
  resolveNewBotCreateDisabledReason,
  resolveNewBotRuntimeChoice,
  type NewBotRuntimeChoice,
  type NewBotUpgradeLabel,
} from "@sigo/cloud-environments/headless";
import type { CodingCliChoice } from "@sigo/model-access/contract";
import { buildDetectedAgentOptions, defaultAgentOptionId } from "@sigo/model-access/headless";
import { Link, useNavigate } from "@tanstack/react-router";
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
import { settingsLink } from "../settings/settings-links.ts";
import { isApple } from "../workbench/shortcuts.ts";
import { botLink } from "./bot-links.ts";
import { useCreateBotMutation } from "./bots-api.ts";
import { useModelAccessOverview } from "./model-access-api.ts";

const DEFAULT_NEW_BOT_NAME = "Nova";
const DEFAULT_NEW_BOT_AVATAR: BotAvatar = { seed: 5, tone: 5 };

function toBotAgentDriver(choice: CodingCliChoice): BotAgentDriver {
  if (choice === "codex") return "codex";
  if (choice === "opencode") return "opencode";
  return "claude-code";
}

/** Build the minimal `CreateBotRequest` emitted by the DeskBotNew dialog. */
export function buildNewBotCreateRequest(input: {
  readonly name: string;
  readonly avatar: BotAvatar;
  readonly runtime: BotRuntimeTarget;
  readonly recommendedChoice: CodingCliChoice;
  readonly targetEnvironmentId?: string | undefined;
}): CreateBotRequest {
  return {
    name: input.name.trim(),
    preset: "blank",
    avatar: input.avatar,
    responsibility: "",
    runtime: input.runtime,
    agentDriver: toBotAgentDriver(input.recommendedChoice),
    ...(input.targetEnvironmentId !== undefined && {
      targetEnvironmentId: input.targetEnvironmentId,
    }),
  };
}

export interface NewBotDialogViewProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly name: string;
  readonly onNameChange: (name: string) => void;
  readonly avatar: BotAvatar;
  readonly onSwapAvatar: () => void;
  readonly runtime: BotRuntimeTarget;
  readonly onRuntimeChange: (runtime: BotRuntimeTarget) => void;
  readonly runtimeChoice: NewBotRuntimeChoice;
  readonly submitting: boolean;
  readonly isApplePlatform: boolean;
  readonly onSubmit: () => void;
  readonly renderUpgradeLink?: ((label: NewBotUpgradeLabel) => ReactNode) | undefined;
}

/**
 * Pure presentation of the single-screen New Bot creation dialog (DeskBotNew board, Decision 0052).
 * Renders only halftone avatar with swap action, Name input, Local / Cloud computer Runs on cards,
 * Close button, and primary Create button.
 */
export function NewBotDialogView({
  open,
  onOpenChange,
  name,
  onNameChange,
  avatar,
  onSwapAvatar,
  runtime,
  onRuntimeChange,
  runtimeChoice,
  submitting,
  isApplePlatform,
  onSubmit,
  renderUpgradeLink,
}: NewBotDialogViewProps) {
  const cloudLabelId = useId();
  const cloudDescId = useId();
  const disabledReason = resolveNewBotCreateDisabledReason({
    name,
    runtime,
    choice: runtimeChoice,
  });
  const createDisabled = submitting || disabledReason !== undefined;
  const { local, cloud } = runtimeChoice;

  function onDialogKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.key === "Enter" &&
      (isApplePlatform ? event.metaKey : event.ctrlKey) &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      if (!createDisabled) {
        onSubmit();
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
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
            Create a new Bot with a name, halftone avatar, and runtime environment.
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
              <BotAvatarView seed={avatar.seed} tone={avatar.tone} size="md" />
              <button
                type="button"
                aria-label="Change avatar"
                title="Change avatar"
                data-slot="change-avatar-button"
                onClick={onSwapAvatar}
                className="absolute -right-1.5 -bottom-1 grid size-5.5 cursor-pointer place-items-center rounded-capsule border-0 bg-surface-popover text-fg-muted shadow-rest ring-1 ring-line-hair transition-colors outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
              >
                <RotateCw aria-hidden="true" className="size-2.75" />
              </button>
            </div>
            <label className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-label text-fg-muted">Name</span>
              <input
                type="text"
                value={name}
                onChange={(event) => onNameChange(event.target.value)}
                placeholder="Name your Bot"
                autoFocus
                className="h-8.5 w-full rounded-capsule border-0 bg-fill-regular px-3.5 text-body text-fg outline-none placeholder:text-fg-subtle"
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
                aria-checked={runtime === "local"}
                data-slot="bot-runtime-local-option"
                onClick={() => onRuntimeChange("local")}
                className={cn(
                  "flex cursor-pointer flex-col gap-0.5 rounded-card border-0 px-3.5 py-3 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                  runtime === "local"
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
                  runtime === "cloud"
                    ? "bg-fill-selected text-fg ring-2 ring-accent"
                    : cloud.locked
                      ? "bg-fill-regular text-fg-muted"
                      : "bg-fill-regular text-fg hover:bg-fill-hover",
                )}
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={runtime === "cloud"}
                  aria-disabled={cloud.locked}
                  disabled={cloud.locked}
                  aria-labelledby={cloudLabelId}
                  aria-describedby={cloudDescId}
                  data-slot="bot-runtime-cloud-option"
                  data-exhausted={cloud.locked ? "true" : "false"}
                  onClick={() => onRuntimeChange("cloud")}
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
                        className="relative z-20 flex-none text-label font-medium whitespace-nowrap text-accent"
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
        </div>

        <footer className="flex items-center justify-end px-5.5 pt-1 pb-4.5">
          <Button
            type="button"
            variant="accent"
            size="regular"
            disabled={createDisabled}
            onClick={onSubmit}
            className="h-8 gap-1.5 px-4 font-semibold"
          >
            <span>{submitting ? "Creating…" : "Create"}</span>
            <kbd className="font-sans text-caption font-normal opacity-75">
              {isApplePlatform ? "⌘⏎" : "Ctrl+⏎"}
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
 * recommended local agent driver, and lands directly in the Bot's first-message conversation.
 */
export function NewBotDialog({
  open,
  onOpenChange,
  environmentId,
  computerName,
  localOnline = true,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  environmentId: string;
  computerName: string;
  localOnline?: boolean | undefined;
  onCreated?: () => void;
}) {
  const cloudUsage = useCloudUsage();
  const provisionCloud = useProvisionCloudEnvironment();
  const modelOverview = useModelAccessOverview(environmentId, undefined, open);
  const detectedClis = modelOverview.data?.detectedClis ?? [];
  const agentOptions = buildDetectedAgentOptions(detectedClis);
  const recommendedChoice = defaultAgentOptionId(detectedClis);
  const selectedAgent =
    agentOptions.find((option) => option.id === recommendedChoice) ?? agentOptions[0];

  const runtimeChoice = resolveNewBotRuntimeChoice({
    hasOnlineLocal: localOnline,
    computerName,
    agentName: selectedAgent?.label ?? "Claude Code",
    agentDetected: modelOverview.data !== undefined ? (selectedAgent?.detected ?? false) : true,
    cloudUsage: cloudUsage.data,
  });

  const [name, setName] = useState(DEFAULT_NEW_BOT_NAME);
  const [avatar, setAvatar] = useState<BotAvatar>(DEFAULT_NEW_BOT_AVATAR);
  const [selectedRuntime, setSelectedRuntime] = useState<BotRuntimeTarget | null>(null);
  const [wasOpen, setWasOpen] = useState(open);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setName(DEFAULT_NEW_BOT_NAME);
      setAvatar(DEFAULT_NEW_BOT_AVATAR);
      setSelectedRuntime(null);
    }
  }

  const runtime: BotRuntimeTarget = selectedRuntime ?? runtimeChoice.defaultRuntime;
  const navigate = useNavigate();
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
      buildNewBotCreateRequest({
        name,
        avatar,
        runtime,
        recommendedChoice,
        targetEnvironmentId,
      }),
      {
        onSuccess(created) {
          onOpenChange(false);
          onCreated?.();
          void navigate(botLink(created.bot.environmentId, created.bot.id));
        },
        onError() {
          toast.error("Could not create Bot. Please try again.");
        },
      },
    );
  }

  return (
    <NewBotDialogView
      open={open}
      onOpenChange={onOpenChange}
      name={name}
      onNameChange={setName}
      avatar={avatar}
      onSwapAvatar={() => setAvatar((current) => nextBotAvatar(current))}
      runtime={runtime}
      onRuntimeChange={setSelectedRuntime}
      runtimeChoice={runtimeChoice}
      submitting={submitting}
      isApplePlatform={isApple}
      onSubmit={() => void submit()}
      renderUpgradeLink={(label) => (
        <Link
          {...settingsLink("plan")}
          onClick={() => onOpenChange(false)}
          data-slot="new-bot-upgrade-link"
          className="relative z-20 flex-none text-label font-medium whitespace-nowrap text-accent! no-underline hover:underline focus-visible:rounded-inner focus-visible:outline-2 focus-visible:outline-line-focus"
        >
          {label}
        </Link>
      )}
    />
  );
}
