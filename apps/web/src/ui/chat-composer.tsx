import { takeAgentCommand } from "@sigo/commands/agent";
import type { ChatTerminal } from "@sigo/conversations/client";
import { ChatRefusalCode, type ChatPanel, type ChatStatus } from "@sigo/daemon-protocol";
import { useEffect, useEffectEvent, useId, useImperativeHandle, useRef, useState } from "react";
import type * as React from "react";

import {
  ComposerPlusMenu,
  ComposerSendButton,
  ComposerStopButton,
} from "./chat-composer-buttons.tsx";
import { CHAT_IMAGE_TYPES, ComposerImages } from "./chat-composer-images.tsx";
import {
  ComposerPicker,
  composerRowId,
  useComposerMenu,
  type ComposerMenuItem,
  type SearchChatFiles,
} from "./chat-composer-menu.tsx";
import { ChatSettingMenu } from "./chat-composer-settings.tsx";
import type { ChatDraftSlot } from "./chat-drafts.ts";
import { ChatLimits } from "./chat-limits.tsx";
import { panelKeyOf } from "./chat-panel.tsx";
import { ChatProblem } from "./chat-problem.tsx";
import { COMPOSER_TEXT_CLASS } from "./lib/composer-look.ts";
import { isComposingKey } from "./lib/composing-key.ts";
import { cn } from "./lib/utils.ts";
import { useChatDraft } from "./use-chat-draft.ts";

/** Something new has just come up below the hand: what was typed for the thing before does not go into it (rule A6). */
const NEW_TARGET_MS = 600;

/** Elements in the card that keep their own press: everything else focuses the field. */
const CONTROLS = "button, a, input, textarea, section, [role='listbox'], [role='menu']";

/** Where the words in the message field go. */
export type ComposerTarget =
  | { readonly kind: "message" }
  | {
      readonly kind: "answer";
      readonly id: string;
      /** The agent takes an answer in the person's own words. */
      readonly words: boolean;
      /** Options ticked in a question that takes several. */
      readonly ticked: number;
      readonly submit: (words: string) => Promise<boolean>;
    }
  | { readonly kind: "panel"; readonly panel: ChatPanel };

export interface ChatComposerHandle {
  readonly focus: () => void;
  /** Nothing is written. */
  readonly blank: () => boolean;
  /** Puts the words into the field, to be read before they are sent. */
  readonly fill: (words: string) => void;
}

interface ChatComposerProps {
  readonly chat: ChatTerminal;
  readonly agentName: string;
  /** The terminal's folder; another one has other commands and skills. */
  readonly folder: string | undefined;
  readonly status: ChatStatus | undefined;
  readonly target: ComposerTarget;
  /** What stands above the field in the same card. */
  readonly top: React.ReactNode;
  readonly draftSlot: ChatDraftSlot;
  readonly searchFiles: SearchChatFiles | undefined;
  /** While nothing is written, a digit may answer the card. */
  readonly onBlank: (blank: boolean) => void;
  readonly ref?: React.Ref<ChatComposerHandle> | undefined;
}

/**
 * The bottom of a chat (ChatComposer board): one card with what waits on top and the message field as its last row, and
 * under it the agent's settings, a note and its limits. The same field takes a message, an answer in the person's own
 * words, and what is typed into the agent's own screen.
 */
export function ChatComposer({
  chat,
  agentName,
  folder,
  status,
  target,
  top,
  draftSlot,
  searchFiles,
  onBlank,
  ref,
}: ChatComposerProps) {
  const [stopping, setStopping] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const secret = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const newTargetAt = useRef(Number.NEGATIVE_INFINITY);
  const listId = useId();
  const suggestionHint = useId();
  const draft = useChatDraft(chat, draftSlot, input);
  const { text, caret, images, refusal, setRefusal } = draft;

  const message = target.kind === "message";
  const panel = target.kind === "panel" ? target.panel : undefined;
  const phase = status?.phase;
  const working = phase?.case === "working";
  const suggestion = message && phase?.case === "idle" ? phase.value.suggestion : "";
  // Only shown, as in the agent's own field: Tab does not take it.
  const example = message && phase?.case === "notStarted" ? phase.value.example : "";
  const unsent = refusal?.code === ChatRefusalCode.DRAFT ? refusal : undefined;
  const typed = text.trim() !== "";
  const menu = useComposerMenu({
    chat,
    enabled: message,
    draft: text,
    caret,
    searchFiles,
    commandsOf: `${agentName}\n${folder ?? ""}`,
  });

  const targetId = target.kind === "answer" ? target.id : panel?.id;
  useEffect(() => {
    if (targetId) newTargetAt.current = performance.now();
  }, [targetId]);
  const tooSoon = () => performance.now() - newTargetAt.current < NEW_TARGET_MS;
  const tellBlank = useEffectEvent(onBlank);
  useEffect(() => tellBlank(!typed), [typed]);

  async function typeInto({ id, secret: hidden }: ChatPanel) {
    const words = hidden ? (secret.current?.value ?? "") : draft.take();
    if (!words) return;
    if (secret.current) secret.current.value = "";
    const refused = await chat.press(id, { text: words });
    // A secret is never kept, so it is typed again.
    if (refused) draft.giveBack({ text: hidden ? "" : words, refusal: refused });
  }

  async function send() {
    if (tooSoon()) return;
    if (panel) return typeInto(panel);
    if (target.kind === "answer" && (target.words || !typed)) {
      if (!typed && target.ticked === 0) return;
      const words = draft.take();
      // Why it did not go in is on the card.
      if (!(await target.submit(words))) draft.giveBack({ text: words });
      return;
    }
    return draft.sendMessage();
  }

  function stop() {
    if (stopping) return;
    setStopping(true);
    setRefusal(undefined);
    void chat
      .stop()
      .then(setRefusal)
      .finally(() => setStopping(false));
  }

  function insert(words: string) {
    const start = menu?.start ?? caret;
    draft.write(text.slice(0, start) + words + text.slice(caret), start + words.length);
  }

  function pick(item: ComposerMenuItem, how: "run" | "complete") {
    // A folder stays open for the next part of the path.
    if (item.kind === "file")
      return insert(item.file.folder ? `@${item.file.mention}` : `@${item.file.mention} `);
    if (!menu) return;
    const taken = takeAgentCommand(item.command, how, text, caret, menu);
    if (taken.run === undefined) draft.write(taken.draft, taken.caret);
    else void draft.runCommand(taken.run);
  }

  function onMenuKey(event: React.KeyboardEvent): boolean {
    if (!menu) return false;
    const step = ({ ArrowDown: 1, ArrowUp: -1 } as const)[event.key];
    const { chosen } = menu;
    // Without a list only Esc is the menu's: the field works as if there were none.
    if (event.key === "Escape") menu.close();
    else if (menu.status) return false;
    else if (step) menu.move(step);
    else if (event.key === "Tab" && !event.shiftKey) {
      if (chosen) pick(chosen, "complete");
    } else if (event.key === "Enter" && !event.shiftKey && chosen) pick(chosen, "run");
    else return false;
    return true;
  }

  /** Letters are typed; the other keys that the agent's screen names go to it. */
  function onPanelKey(event: React.KeyboardEvent): boolean {
    const written = panel?.secret ? secret.current?.value : text;
    if (!panel || written || (event.key.length === 1 && !event.ctrlKey)) return false;
    const key = panelKeyOf(event);
    if (!panel.keys.some((known) => known.key === key)) return false;
    if (!event.repeat && !tooSoon()) void chat.press(panel.id, { key }).then(setRefusal);
    return true;
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (isComposingKey(event)) return;
    if (onMenuKey(event) || onPanelKey(event)) event.stopPropagation();
    else if (event.key === "Tab" && !event.shiftKey && suggestion && !text) draft.write(suggestion);
    else if (event.key === "Escape" && working) {
      event.stopPropagation();
      stop();
    } else if (event.key === "Enter" && !event.shiftKey) {
      if (!event.repeat) void send();
    } else return;
    event.preventDefault();
  }

  useImperativeHandle(ref, () => ({
    focus: () => (secret.current ?? input.current)?.focus(),
    blank: () => !typed && images.images.length === 0,
    fill(words) {
      draft.write(words);
      input.current?.focus();
    },
  }));

  const backToField = (event: Event) => {
    event.preventDefault();
    input.current?.focus();
  };
  const ticked = target.kind === "answer" ? target.ticked : 0;
  const words = target.kind === "answer" && target.words;
  const answers = ticked > 0 && (words || !typed) ? ticked + (typed ? 1 : 0) : 0;
  const label = panel
    ? "Type into this screen"
    : words
      ? "Or answer in your own words"
      : `Message ${agentName}`;
  const nothing =
    !panel?.secret && !typed && ticked === 0 && !(message && images.images.length > 0);
  const note =
    images.uploading > 0
      ? uploadNote(images.uploading, draft.waiting)
      : working && message && typed
        ? `Sent when ${agentName} is done with this turn`
        : status?.settings.find(({ problem }) => problem)?.problem;
  const above = unsent ? (
    <ChatProblem
      title="The terminal has text that was not sent"
      body={`“${unsent.draft}”`}
      actions={[
        { label: "Send mine instead", run: () => void draft.sendMessage(true) },
        {
          label: "Edit that text",
          run() {
            draft.editTerminalText(unsent.draft);
            input.current?.focus();
          },
        },
      ]}
    />
  ) : (
    top
  );

  return (
    <div data-slot="chat-composer" className="flex min-h-0 flex-col gap-1">
      <div
        className="relative flex min-h-0 flex-col"
        onDragOver={(event) => {
          if (message && event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDrop={(event) => {
          if (!message || !images.add([...event.dataTransfer.files])) return;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {menu && (
          <ComposerPicker
            id={listId}
            menu={menu}
            onPick={(item) => pick(item, "run")}
            onRetry={() => input.current?.focus()}
          />
        )}
        <div
          data-slot="chat-composer-card"
          onMouseDown={(event) => {
            if (!(event.target instanceof Element) || event.target.closest(CONTROLS)) return;
            event.preventDefault();
            input.current?.focus();
          }}
          className={cn(
            "flex min-h-0 flex-col overflow-hidden rounded-panel bg-surface-popover transition-shadow focus-within:shadow-composer-focus",
            above ? "shadow-composer-focus" : "shadow-composer",
          )}
        >
          {above && (
            <>
              <div className="flex min-h-0 flex-col overflow-y-auto">{above}</div>
              <div aria-hidden="true" className="mx-4.5 h-px flex-none bg-line-hair" />
            </>
          )}
          <div className="flex flex-none flex-col gap-2 p-2">
            <ComposerImages images={images.images} onRemove={images.remove} />
            <div className="flex items-end gap-1">
              <ComposerPlusMenu
                disabled={!message}
                onAttachImage={() => picker.current?.click()}
                onMentionFile={
                  searchFiles && (() => insert(/(^|\s)$/.test(text.slice(0, caret)) ? "@" : " @"))
                }
                onCloseAutoFocus={backToField}
              />
              {panel?.secret ? (
                <input
                  ref={secret}
                  type="password"
                  autoComplete="off"
                  aria-label={label}
                  placeholder={label}
                  onKeyDown={onKeyDown}
                  className="m-1 h-6 min-w-0 flex-1 border-0 bg-transparent p-0 text-body-xl text-fg outline-none placeholder:text-fg-subtle"
                />
              ) : (
                <textarea
                  ref={input}
                  rows={1}
                  value={text}
                  aria-label={label}
                  placeholder={suggestion || example || label}
                  aria-describedby={suggestion && !text ? suggestionHint : undefined}
                  aria-autocomplete="list"
                  aria-controls={menu && !menu.status ? listId : undefined}
                  aria-activedescendant={menu?.chosen && composerRowId(listId, menu.chosen)}
                  onChange={({ target: field }) => draft.type(field.value, field.selectionStart)}
                  onSelect={(event) => draft.setCaret(event.currentTarget.selectionStart)}
                  onPaste={(event) => {
                    const { clipboardData, currentTarget: field } = event;
                    const taken =
                      (message && images.add([...clipboardData.files])) ||
                      draft.paste(
                        clipboardData.getData("text/plain"),
                        field.selectionStart,
                        field.selectionEnd,
                      );
                    if (taken) event.preventDefault();
                  }}
                  onKeyDown={onKeyDown}
                  className={cn(COMPOSER_TEXT_CLASS, "m-1 min-w-0")}
                />
              )}
              {suggestion && (
                <span id={suggestionHint} className="sr-only">
                  Press Tab to use the suggestion
                </span>
              )}
              {working && (
                <ComposerStopButton agentName={agentName} disabled={stopping} onClick={stop} />
              )}
              {!(working && nothing) && (
                <ComposerSendButton
                  answers={answers}
                  disabled={nothing}
                  onClick={() => void send()}
                />
              )}
            </div>
            <input
              ref={picker}
              type="file"
              accept={CHAT_IMAGE_TYPES}
              multiple
              hidden
              onChange={({ target: files }) => {
                images.add([...(files.files ?? [])]);
                files.value = "";
              }}
            />
          </div>
        </div>
      </div>
      <div className="flex min-h-7 flex-none items-center gap-0.5 px-2.5">
        {status && status.settings.length > 0 && (
          <div
            role="group"
            aria-label={`${agentName} settings`}
            className="flex min-w-0 items-center gap-0.5"
          >
            {status.settings.map((setting) => (
              <ChatSettingMenu
                key={setting.id}
                chat={chat}
                setting={setting}
                working={working}
                agentName={agentName}
                onCommand={(command) => void draft.runCommand(command)}
                onRefused={setRefusal}
                onCloseAutoFocus={backToField}
              />
            ))}
          </div>
        )}
        <span
          role="status"
          className={cn(
            "min-w-0 flex-1 px-1.5 text-right text-label text-fg-subtle tabular-nums",
            refusal && !unsent && "text-danger",
          )}
        >
          {refusal && !unsent ? refusal.text : note}
        </span>
        {status?.limits && <ChatLimits limits={status.limits} agentName={agentName} />}
      </div>
    </div>
  );
}

/** Before Send it says only that images upload; after Send, that the message waits for them. */
function uploadNote(images: number, waiting: boolean): string {
  const uploading = `Uploading ${images} ${images === 1 ? "image" : "images"}`;
  return waiting ? `${uploading}. It is sent when that is done.` : uploading;
}
