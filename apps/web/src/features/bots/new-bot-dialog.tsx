import {
  BOT_PRESETS,
  getBotPreset,
  nextBotAvatar,
  type BotAgentDriver,
  type BotAvatar,
  type BotPresetId,
  type BotRuntimeTarget,
} from "@sigo/bots/contract";
import { resolveNewBotRuntimeChoice } from "@sigo/cloud-environments/headless";
import type { CodingCliChoice } from "@sigo/model-access/contract";
import { buildDetectedAgentOptions, defaultAgentOptionId } from "@sigo/model-access/headless";
import { Link, useNavigate } from "@tanstack/react-router";
import { Cloud, Download, Laptop, Lock, RotateCw, X } from "lucide-react";
import { useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";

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

function toBotAgentDriver(choice: CodingCliChoice): BotAgentDriver {
  if (choice === "codex") return "codex";
  if (choice === "opencode") return "opencode";
  return "claude-code";
}

interface ImportedFiles {
  soul?: string | undefined;
  memory?: string | undefined;
  agents?: string | undefined;
}

/**
 * Single-screen New Bot creation dialog (DeskBotNew board, Decision 0052).
 * Supports the 4 canonical presets, cycling halftone accent avatars, optional SOUL/MEMORY/AGENTS file imports,
 * runtime environment selection, collapsed agent picker, and Cmd+Enter submission landing directly in BotConversation.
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
  const initialPreset = getBotPreset("issue-to-pr");
  const cloudUsage = useCloudUsage();
  const provisionCloud = useProvisionCloudEnvironment();
  const runtimeChoice = resolveNewBotRuntimeChoice({
    hasOnlineLocal: localOnline,
    cloudUsage: cloudUsage.data,
  });
  const [preset, setPreset] = useState<BotPresetId>(initialPreset.id);
  const [name, setName] = useState(initialPreset.defaultName);
  const [responsibility, setResponsibility] = useState(initialPreset.defaultResponsibility);
  const [avatar, setAvatar] = useState<BotAvatar>(initialPreset.defaultAvatar);
  const [runtime, setRuntime] = useState<BotRuntimeTarget>(runtimeChoice.defaultRuntime);
  const [selectedAgentChoice, setSelectedAgentChoice] = useState<CodingCliChoice | null>(null);
  const [agentExpanded, setAgentExpanded] = useState(false);
  const [imports, setImports] = useState<ImportedFiles>({});
  const [wasOpen, setWasOpen] = useState(open);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const modelOverview = useModelAccessOverview(environmentId, undefined, open);
  const detectedClis = modelOverview.data?.detectedClis ?? [];
  const agentOptions = buildDetectedAgentOptions(detectedClis);
  const recommendedChoice = defaultAgentOptionId(detectedClis);
  const activeAgentChoice = selectedAgentChoice ?? recommendedChoice;

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      const def = getBotPreset("issue-to-pr");
      setPreset(def.id);
      setName(def.defaultName);
      setResponsibility(def.defaultResponsibility);
      setAvatar(def.defaultAvatar);
      setRuntime(runtimeChoice.defaultRuntime);
      setSelectedAgentChoice(null);
      setAgentExpanded(false);
      setImports({});
    }
  }

  const navigate = useNavigate();
  const createBot = useCreateBotMutation(environmentId);
  const submitting = createBot.isPending || provisionCloud.isPending;

  function selectPreset(nextId: BotPresetId) {
    const def = getBotPreset(nextId);
    setPreset(nextId);
    setName(def.defaultName);
    setResponsibility(def.defaultResponsibility);
    setAvatar(def.defaultAvatar);
  }

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const fileList = event.target.files;
    if (!fileList || fileList.length === 0) return;
    const next: ImportedFiles = { ...imports };
    let matchedCount = 0;

    for (const file of Array.from(fileList)) {
      const upper = file.name.toUpperCase();
      const content = await file.text();
      if (upper === "SOUL.MD" || upper.endsWith("/SOUL.MD")) {
        next.soul = content;
        matchedCount += 1;
      } else if (upper === "MEMORY.MD" || upper.endsWith("/MEMORY.MD")) {
        next.memory = content;
        matchedCount += 1;
      } else if (upper === "AGENTS.MD" || upper.endsWith("/AGENTS.MD")) {
        next.agents = content;
        matchedCount += 1;
      } else if (!next.soul) {
        next.soul = content;
        matchedCount += 1;
      }
    }
    setImports(next);
    if (matchedCount > 0) {
      toast.success(`Imported ${matchedCount} ${matchedCount === 1 ? "file" : "files"}`);
    }
    event.target.value = "";
  }

  async function submit() {
    const trimmedName = name.trim();
    if (!trimmedName || submitting) return;
    if (runtime === "cloud" && runtimeChoice.cloudLocked) {
      toast.error(
        cloudUsage.data?.plan === "free"
          ? "Cloud computer is not included on Free. Upgrade to Pro or choose Local."
          : "Today's cloud computer time is used up. Upgrade your plan or choose Local.",
      );
      return;
    }
    const hasImports = Boolean(imports.soul || imports.memory || imports.agents);
    let targetEnvironmentId: string | undefined;
    if (runtime === "cloud" && cloudUsage.signedIn) {
      const existingCloud = cloudUsage.data?.environments[0];
      if (existingCloud) {
        targetEnvironmentId = existingCloud.environmentId;
      } else {
        try {
          const provisioned = await provisionCloud.mutateAsync({ name: "Cloud environment" });
          targetEnvironmentId = provisioned.environmentId;
        } catch {
          toast.error("Could not provision a cloud environment. Please try again.");
          return;
        }
      }
    }
    createBot.mutate(
      {
        name: trimmedName,
        preset,
        avatar,
        responsibility: responsibility.trim(),
        runtime,
        agentDriver: toBotAgentDriver(activeAgentChoice),
        ...(hasImports && { imports }),
        ...(targetEnvironmentId !== undefined && { targetEnvironmentId }),
      },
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

  function onDialogKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.key === "Enter" &&
      (isApple ? event.metaKey : event.ctrlKey) &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      void submit();
    }
  }

  const selectedAgent =
    agentOptions.find((option) => option.id === activeAgentChoice) ?? agentOptions[0]!;
  const importedNames = [
    imports.soul ? "SOUL.md" : undefined,
    imports.memory ? "MEMORY.md" : undefined,
    imports.agents ? "AGENTS.md" : undefined,
  ].filter((item): item is string => Boolean(item));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="new-bot-dialog"
        size="lg"
        showCloseButton={false}
        onKeyDown={onDialogKeyDown}
        className="gap-0 overflow-hidden rounded-panel border-0 bg-surface-card p-0 shadow-modal ring-1 ring-line-hair"
      >
        <DialogHeader className="flex flex-row items-center gap-3 px-5.5 pt-4.5 pb-1 text-left">
          <DialogTitle className="flex-1 text-body-lg font-semibold text-fg">New Bot</DialogTitle>
          <DialogDescription className="sr-only">
            Create a new Bot with a template, halftone avatar, runtime environment, and optional
            SOUL.md, MEMORY.md, or AGENTS.md imports.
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

        <div className="flex flex-col gap-4 px-5.5 pt-3 pb-5">
          {/* Template preset chips */}
          <div role="radiogroup" aria-label="Templates" className="flex flex-wrap gap-1.5">
            {BOT_PRESETS.map((item) => {
              const selected = item.id === preset;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-slot="bot-preset-chip"
                  data-preset={item.id}
                  onClick={() => selectPreset(item.id)}
                  className={cn(
                    "h-7 cursor-pointer rounded-capsule border-0 px-3 text-label transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                    selected
                      ? "bg-accent-dim font-semibold text-fg-on-accent-dim"
                      : "bg-fill-regular font-medium text-fg-muted hover:bg-fill-hover hover:text-fg",
                  )}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          {/* Halftone avatar + Name */}
          <div className="flex items-center gap-3">
            <div className="relative flex-none">
              <BotAvatarView seed={avatar.seed} tone={avatar.tone} size="md" />
              <button
                type="button"
                aria-label="Change avatar"
                title="Change avatar"
                data-slot="change-avatar-button"
                onClick={() => setAvatar((current) => nextBotAvatar(current))}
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
                onChange={(event) => setName(event.target.value)}
                placeholder="Name your Bot"
                autoFocus
                className="h-8.5 w-full rounded-capsule border-0 bg-fill-regular px-3.5 text-body text-fg outline-none placeholder:text-fg-subtle focus-visible:ring-2 focus-visible:ring-line-focus"
              />
            </label>
          </div>

          {/* What it does */}
          <label className="flex flex-col gap-1">
            <span className="text-label text-fg-muted">
              What it does <span className="text-fg-subtle">· optional</span>
            </span>
            <textarea
              rows={2}
              value={responsibility}
              onChange={(event) => setResponsibility(event.target.value)}
              placeholder="Describe what this Bot handles"
              className="resize-none rounded-card border-0 bg-fill-regular px-3.5 py-2 text-body text-fg outline-none placeholder:text-fg-subtle focus-visible:ring-2 focus-visible:ring-line-focus"
            />
          </label>

          {/* Runs on */}
          <div className="flex flex-col gap-1.5">
            <span className="text-label text-fg-muted">Runs on</span>
            <div role="radiogroup" aria-label="Runs on" className="grid grid-cols-2 gap-2">
              <button
                type="button"
                role="radio"
                aria-checked={runtime === "local"}
                onClick={() => setRuntime("local")}
                className={cn(
                  "flex cursor-pointer flex-col gap-0.5 rounded-card border-0 px-3.5 py-3 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                  runtime === "local"
                    ? "bg-fill-selected text-fg ring-2 ring-accent"
                    : "bg-fill-regular text-fg hover:bg-fill-hover",
                )}
              >
                <span className="flex items-center gap-2">
                  <Laptop aria-hidden="true" className="size-3.5 flex-none" />
                  <span className="flex-1 text-body font-semibold">Local</span>
                </span>
                <span className="text-label text-fg-muted">
                  Pauses when the computer sleeps or goes offline; resumes when it returns
                </span>
                <span className="text-label text-fg-subtle">
                  {localOnline
                    ? `${computerName} online · free forever`
                    : `${computerName} offline · free forever`}
                </span>
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={runtime === "cloud"}
                disabled={runtimeChoice.cloudLocked}
                data-slot="bot-runtime-cloud-option"
                data-exhausted={runtimeChoice.cloudLocked ? "true" : "false"}
                onClick={() => setRuntime("cloud")}
                className={cn(
                  "flex cursor-pointer flex-col gap-0.5 rounded-card border-0 px-3.5 py-3 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-60",
                  runtime === "cloud"
                    ? "bg-fill-selected text-fg ring-2 ring-accent"
                    : "bg-fill-regular text-fg hover:bg-fill-hover",
                )}
              >
                <span className="flex items-center gap-2">
                  {runtimeChoice.cloudLocked ? (
                    <Lock aria-hidden="true" className="size-3.5 flex-none text-fg-muted" />
                  ) : (
                    <Cloud aria-hidden="true" className="size-3.5 flex-none" />
                  )}
                  <span className="flex-1 text-body font-semibold">Cloud environment</span>
                </span>
                <span className="text-label text-fg-muted">
                  Runs 24/7, keeps working with the computer closed
                </span>
                <span data-slot="bot-runtime-cloud-quota" className="text-label text-fg-subtle">
                  {runtimeChoice.cloudNote}
                </span>
              </button>
            </div>
            {runtimeChoice.cloudLocked && (
              <div
                data-slot="new-bot-cloud-exhausted"
                className="flex items-center justify-between gap-2 rounded-card bg-fill-regular px-3.5 py-2 text-label text-fg-muted"
              >
                <span>
                  {cloudUsage.data?.plan === "free"
                    ? "Cloud computer is not included on Free."
                    : "Today's cloud computer time is used up."}
                </span>
                <Link
                  {...settingsLink("plan")}
                  onClick={() => onOpenChange(false)}
                  data-slot="new-bot-upgrade-link"
                  className="font-semibold text-accent! no-underline hover:underline"
                >
                  {cloudUsage.data?.plan === "pro" ? "Upgrade to Max" : "Upgrade to Pro"}
                </Link>
              </div>
            )}
          </div>

          {/* Agent row (collapsed by default, auto-detected from host environment, Change expands) */}
          <div
            data-slot="bot-agent-selector"
            data-agent-id={selectedAgent.id}
            data-agent-detected={selectedAgent.detected ? "true" : "false"}
            className="flex flex-col gap-2 rounded-card bg-fill-regular px-3.5 py-2"
          >
            <div className="flex min-h-6 items-center gap-2">
              <span className="text-label text-fg-muted">Agent</span>
              <span className="min-w-0 flex-1 truncate text-body font-medium text-fg">
                {selectedAgent.label}{" "}
                <span className="text-label font-normal text-fg-subtle">{selectedAgent.note}</span>
              </span>
              <button
                type="button"
                aria-expanded={agentExpanded}
                onClick={() => setAgentExpanded((expanded) => !expanded)}
                className="h-7 flex-none cursor-pointer rounded-capsule border-0 bg-surface-popover px-3 text-label font-medium text-accent shadow-rest transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
              >
                {agentExpanded ? "Done" : "Change"}
              </button>
            </div>
            {agentExpanded && (
              <div
                role="radiogroup"
                aria-label="Coding agent"
                className="flex flex-wrap gap-1.5 pt-1"
              >
                {agentOptions.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={option.id === activeAgentChoice}
                    data-slot="bot-agent-option"
                    data-agent-id={option.id}
                    data-detected={option.detected ? "true" : "false"}
                    onClick={() => setSelectedAgentChoice(option.id)}
                    className={cn(
                      "h-7 cursor-pointer rounded-capsule border-0 px-3 text-label transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                      option.id === activeAgentChoice
                        ? "bg-accent-dim font-semibold text-fg-on-accent-dim"
                        : "bg-surface-popover font-medium text-fg-muted hover:text-fg",
                    )}
                  >
                    {option.label}
                    {option.detected ? " · detected" : ""}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Imported file indicators */}
          {importedNames.length > 0 && (
            <div
              data-slot="bot-imported-files"
              className="flex flex-wrap items-center gap-1.5 text-label text-fg-muted"
            >
              <span>Imported:</span>
              {importedNames.map((fileName) => (
                <span
                  key={fileName}
                  className="inline-flex h-6 items-center gap-1 rounded-capsule bg-fill-regular px-2.5 font-mono text-caption text-fg"
                >
                  {fileName}
                </span>
              ))}
              <button
                type="button"
                onClick={() => setImports({})}
                className="cursor-pointer border-0 bg-transparent text-label text-fg-subtle underline hover:text-fg"
              >
                Clear
              </button>
            </div>
          )}
        </div>

        <footer className="flex items-center gap-2 px-5.5 pt-3.5 pb-4.5">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".md,.txt,text/markdown,text/plain"
            data-slot="bot-import-input"
            aria-label="Import SOUL.md, MEMORY.md, AGENTS.md from files"
            onChange={(event) => void handleFileChange(event)}
            className="sr-only"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left text-label text-fg-muted transition-colors outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            <Download aria-hidden="true" className="size-3.25 flex-none" />
            <span className="truncate">Import SOUL.md, MEMORY.md, AGENTS.md from files</span>
          </button>
          <Button
            type="button"
            variant="secondary"
            size="small"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="accent"
            size="small"
            disabled={
              !name.trim() || submitting || (runtime === "cloud" && runtimeChoice.cloudLocked)
            }
            onClick={() => void submit()}
          >
            <span>{submitting ? "Creating…" : "Create"}</span>
            <kbd className="font-sans text-caption font-normal opacity-75">
              {isApple ? "⌘⏎" : "Ctrl+⏎"}
            </kbd>
          </Button>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
