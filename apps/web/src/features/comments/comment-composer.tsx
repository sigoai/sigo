import { createCollabExtensions, markdownToProseMirrorJson } from "@sigo/collab/schema";
import { MAX_COMMENT_LENGTH } from "@sigo/comments/contract";
import type { Editor } from "@tiptap/core";
import { Placeholder, UndoRedo } from "@tiptap/extensions";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import type { Transaction } from "@tiptap/pm/state";
import { EditorContent, ReactNodeViewRenderer, useEditor } from "@tiptap/react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import { Button, cn } from "../../ui/index.ts";
import { usesAppleKeyboard, isComposingKey } from "../../ui/lib/editor-keyboard.ts";
import { TableControlsToolbar, withCollabBlockViews } from "../documents/collab-block-views.tsx";
import { collabCodeHighlightPluginKey } from "../documents/collab-code-highlight.ts";
import { DocumentSlashMenu } from "../documents/document-slash-menu.tsx";
import { useEditorMenu } from "../documents/use-editor-menu.ts";
import { useSlashMenu } from "../documents/use-slash-menu.ts";
import {
  AttachButton,
  AttachmentPicker,
  CommentAttachmentRows,
  pastedFiles,
  uploadsProblem,
  type CommentAttachmentField,
} from "./comment-attachment-field.tsx";
import { joinCommentAttachments, splitCommentAttachments } from "./comment-attachments.ts";
import { CommentMentionNodeView } from "./comment-mention.tsx";
import { useCommentReferences } from "./comment-references.ts";
import {
  COMMENT_SUGGESTIONS_HEIGHT,
  COMMENT_SUGGESTIONS_INSET,
  CommentSuggestionList,
} from "./comment-suggestion-list.tsx";
import {
  applyCommentSuggestion,
  commentSuggestions,
  findCommentSuggestionCommand,
} from "./comment-suggestions.ts";
import { commentMarkdown } from "./comment-text.ts";
import {
  followUnlinkedKeys,
  linkAllTaskKeys,
  linkTypedTaskKeys,
  type UnlinkedKeys,
} from "./link-task-keys.ts";
import { useAfterPress } from "./use-after-press.ts";

export interface CommentComposerProps {
  /** Names the field, and stands in it while it is empty: `Add a comment`, `Leave a reply…`. */
  readonly label: string;
  /** The draft, as Markdown. The owner keeps it and gives back what `onValueChange` reports. */
  readonly value: string;
  readonly onValueChange: (markdown: string) => void;
  readonly submitLabel: "Comment" | "Reply" | "Save";
  /** Gets the trimmed text, never empty and never too long. The owner then clears the draft. */
  readonly onSubmit: (markdown: string) => void;
  /** Shows `Cancel`, for the edit of a comment. */
  readonly onCancel?: (() => void) | undefined;
  /** Why the text was not posted. */
  readonly problem?: string | undefined;
  /** Takes files. The ones that are there are the last lines of `value`. */
  readonly attachments?: CommentAttachmentField | undefined;
  readonly autoFocus?: boolean | undefined;
}

const BUTTON_CLASS = "h-7 gap-1.75 px-3 text-body";
const PROBLEM_CLASS = "mt-2 mb-0 text-body leading-5 text-danger";

function createExtensions(label: string) {
  const blocks = withCollabBlockViews(createCollabExtensions(), {
    serviceOrigin: "",
    getToken: undefined,
  });
  return [
    ...blocks.map((extension) =>
      extension.name === "mentionChip"
        ? extension.extend({ addNodeView: () => ReactNodeViewRenderer(CommentMentionNodeView) })
        : extension,
    ),
    UndoRedo,
    Placeholder.configure({ placeholder: label }),
  ];
}

/** Puts another text in the editor as if it had just opened: `Undo` must not bring back a comment that was posted. */
function replaceText(editor: Editor, markdown: string) {
  const doc = editor.schema.nodeFromJSON(markdownToProseMirrorJson(markdown));
  const { view } = editor;
  view.updateState(
    EditorState.create({ doc, plugins: view.state.plugins, selection: TextSelection.atEnd(doc) }),
  );
  view.dispatch(view.state.tr.setMeta(collabCodeHighlightPluginKey, { refresh: true }));
}

/** Puts text before what is being written, which keeps the caret, the input method and `Undo`. */
function insertBefore(editor: Editor, markdown: string) {
  const { state, view } = editor;
  const { content } = editor.schema.nodeFromJSON(markdownToProseMirrorJson(markdown));
  view.dispatch(
    state.tr.insert(0, content).setMeta("addToHistory", false).setMeta("preventUpdate", true),
  );
}

/** Without this the browser does not let go of a file here. */
function allowFiles(event: DragEvent<HTMLDivElement>) {
  if (event.dataTransfer.types.includes("Files")) event.preventDefault();
}

/** The field for a comment, a reply, or an edit, for one person (TaskActivity board, decision 0215). */
export function CommentComposer({
  label,
  value,
  onValueChange,
  submitLabel,
  onSubmit,
  onCancel,
  problem,
  attachments: files,
  autoFocus = false,
}: CommentComposerProps) {
  const { text, attachments } = splitCommentAttachments(value);
  const uploads = files?.uploads ?? [];
  const container = useRef<HTMLDivElement>(null);
  const problemId = useId();
  const [focused, setFocused] = useState(false);
  const [inTable, setInTable] = useState(false);
  const afterPress = useAfterPress();
  const picker = useRef<HTMLInputElement>(null);
  const pick = () => picker.current?.click();
  const slash = useSlashMenu({
    containerRef: container,
    ...(files && { onPickImage: pick }),
  });
  const references = useCommentReferences();
  const suggestionsId = useId();
  const suggestions = useEditorMenu({
    containerRef: container,
    height: COMMENT_SUGGESTIONS_HEIGHT,
    startInset: COMMENT_SUGGESTIONS_INSET,
    // The list belongs to the caret: it goes when the focus does.
    find: (current) => (current.isFocused ? findCommentSuggestionCommand(current) : null),
    itemsOf: (command) => commentSuggestions(references, command),
    apply: applyCommentSuggestion,
  });
  /** The text the editor holds, which `value` follows a render later. */
  const held = useRef(text);
  const attached = useRef(attachments);
  const unlinked = useRef<UnlinkedKeys>([]);
  /** Why some files were left out. */
  const [leftOut, setLeftOut] = useState<string>();
  /** The uploads that somebody did not want to wait for. */
  const [hurried, setHurried] = useState<readonly number[]>([]);
  const waitsFor = uploads.some(({ id }) => hurried.includes(id))
    ? uploadsProblem(uploads)
    : undefined;

  const length = value.trim().length;
  const excess = length - MAX_COMMENT_LENGTH;
  // Nothing is posted while a name is half written.
  const sendable = (length > 0 || uploads.length > 0) && excess <= 0 && !suggestions.menuProps;
  const open = focused || length > 0 || uploads.length > 0;

  function submit() {
    if (uploads.length > 0) {
      setHurried(uploads.map(({ id }) => id));
      return;
    }
    // A key at the end of the text is not a link yet: more digits could have followed.
    if (editor) linkAllTaskKeys(editor, references?.tasks, unlinked.current);
    const markdown = joinCommentAttachments(held.current.trim(), attached.current);
    if (markdown.length === 0 || markdown.length > MAX_COMMENT_LENGTH) return;
    onSubmit(markdown);
  }

  function attach(chosen: readonly File[]) {
    if (files && chosen.length > 0) setLeftOut(files.attach(chosen));
  }

  function onPaste(event: ClipboardEvent<HTMLDivElement>) {
    const pasted = files ? pastedFiles(event.clipboardData) : [];
    if (pasted.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    attach(pasted);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    // A browser opens a dropped file in place of the page, and the text with it.
    event.preventDefault();
    event.stopPropagation();
    attach([...event.dataTransfer.files]);
  }

  /**
   * Posts with Cmd+Enter. The key belongs to the field while it has the focus, also when there is nothing to
   * send (rule A7). It is taken before the editor sees it: in WebKit the editor drops every Enter that
   * comes right after an input method is done, and people post what they have just composed. The open list of
   * people or Tasks has the keys before it, so that no half-written name is posted.
   */
  function onFirstKey(event: ReactKeyboardEvent) {
    if (isComposingKey(event.nativeEvent)) return;
    if (suggestions.handleKeyDown(event.nativeEvent)) {
      event.stopPropagation();
      return;
    }
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) submit();
  }

  function onKeyDown(event: KeyboardEvent): boolean {
    if (isComposingKey(event)) return false;
    if (slash.handleKeyDown(event)) {
      event.stopPropagation();
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (event.target instanceof HTMLElement) event.target.blur();
      return true;
    }
    return false;
  }

  function onChange(current: Editor, transaction: Transaction) {
    linkTypedTaskKeys(current, references?.tasks, transaction);
    const markdown = commentMarkdown(current.state.doc);
    if (markdown === held.current) return;
    held.current = markdown;
    setLeftOut(undefined);
    onValueChange(joinCommentAttachments(markdown, attached.current));
  }

  function onSelection(current: Editor) {
    slash.sync(current);
    suggestions.sync(current);
    setInTable(current.isActive("table"));
  }

  const handlers = useRef({ onKeyDown, onChange, onSelection, onLeave: suggestions.close });
  useEffect(() => {
    handlers.current = { onKeyDown, onChange, onSelection, onLeave: suggestions.close };
  });

  const [extensions] = useState(() => createExtensions(label));
  const editor = useEditor({
    extensions,
    ...(text && { content: markdownToProseMirrorJson(text) }),
    ...(autoFocus && { autofocus: "end" as const }),
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": label,
        "data-slot": "comment-editor",
      },
      handleKeyDown: (_view, event) => handlers.current.onKeyDown(event),
    },
    onTransaction: ({ transaction }) => {
      unlinked.current = followUnlinkedKeys(unlinked.current, transaction);
    },
    onUpdate: ({ editor: current, transaction }) => {
      handlers.current.onChange(current, transaction);
      handlers.current.onSelection(current);
    },
    onSelectionUpdate: ({ editor: current }) => handlers.current.onSelection(current),
    onFocus: ({ editor: current }) => handlers.current.onSelection(current),
    onBlur: () => handlers.current.onLeave(),
  });

  const list = suggestions.menuProps;
  const activeOption = list && `${suggestionsId}-${list.selectedIndex}`;
  useEffect(() => {
    if (!editor || editor.isDestroyed || !activeOption) return undefined;
    const { dom } = editor.view;
    dom.setAttribute("aria-controls", suggestionsId);
    dom.setAttribute("aria-activedescendant", activeOption);
    return () => {
      dom.removeAttribute("aria-controls");
      dom.removeAttribute("aria-activedescendant");
    };
  }, [editor, activeOption, suggestionsId]);

  // Another text came from outside: the draft was sent, discarded, or given back.
  useLayoutEffect(() => {
    attached.current = splitCommentAttachments(value).attachments;
    if (!editor || editor.isDestroyed || text === held.current) return;
    const written = held.current;
    held.current = text;
    if (written && text.endsWith(written))
      insertBefore(editor, text.slice(0, -written.length).trimEnd());
    else {
      replaceText(editor, text);
      unlinked.current = [];
    }
  }, [editor, text, value]);

  const said = waitsFor ?? leftOut ?? problem;

  function onBlur(event: FocusEvent<HTMLDivElement>) {
    const field = event.currentTarget;
    if (field.contains(event.relatedTarget)) return;
    afterPress(() => setFocused(field.contains(document.activeElement) && document.hasFocus()));
  }

  return (
    <div
      ref={container}
      data-slot="comment-composer"
      className="@container/composer relative"
      onKeyDownCapture={onFirstKey}
      onFocus={() => setFocused(true)}
      onBlur={onBlur}
      onPasteCapture={onPaste}
      onDragOver={allowFiles}
      onDropCapture={onDrop}
    >
      {files && <AttachmentPicker inputRef={picker} onPick={attach} />}
      <div data-open={open} className="sigo-comment-field rounded-row bg-fill-faint">
        {inTable && focused && (
          <div className="px-2 pt-2">
            <TableControlsToolbar editor={editor} readOnly={false} />
          </div>
        )}
        <div className="sigo-collab-editor sigo-comment-text">
          <EditorContent editor={editor} />
        </div>
        <CommentAttachmentRows
          attachments={attachments}
          onRemove={(index) => {
            onValueChange(joinCommentAttachments(held.current, attachments.toSpliced(index, 1)));
            editor?.commands.focus();
          }}
          uploads={uploads}
          onRetryUpload={(id) => files?.retry(id)}
          onRemoveUpload={(id) => {
            files?.remove(id);
            editor?.commands.focus();
          }}
        />
        {open && (
          <div className="flex items-center gap-1.5 p-2 @max-3xs/composer:gap-0.5">
            {files && <AttachButton onPress={pick} />}
            <span className="flex-1" />
            {onCancel && (
              <Button
                variant="ghost"
                className={cn(BUTTON_CLASS, "@max-3xs/composer:px-2")}
                onClick={onCancel}
              >
                Cancel
              </Button>
            )}
            <Button
              variant="secondary"
              className={cn(BUTTON_CLASS, "disabled:text-fg-disabled disabled:opacity-100")}
              disabled={!sendable}
              aria-describedby={excess > 0 || said ? problemId : undefined}
              aria-keyshortcuts={usesAppleKeyboard ? "Meta+Enter" : "Control+Enter"}
              onClick={() => {
                submit();
                // The button has nothing to do now. The next thought goes in the field.
                editor?.commands.focus();
              }}
            >
              {submitLabel}
              <span
                aria-hidden="true"
                className={cn(
                  "text-label",
                  onCancel && "@max-3xs/composer:hidden",
                  sendable && "text-fg-muted",
                )}
              >
                {usesAppleKeyboard ? "\u2318\u23ce" : "Ctrl\u23ce"}
              </span>
            </Button>
          </div>
        )}
      </div>
      {slash.menuProps && <DocumentSlashMenu {...slash.menuProps} describeItems />}
      {list && <CommentSuggestionList {...list} id={suggestionsId} />}
      {excess > 0 ? (
        <p role="alert" id={problemId} className={PROBLEM_CLASS}>
          {`Too long to post. A comment can have up to ${MAX_COMMENT_LENGTH.toLocaleString("en-US")} characters. `}
          {/* Said once, not again with every key. */}
          <span aria-live="off">{`Remove ${excess.toLocaleString("en-US")}.`}</span>
        </p>
      ) : said ? (
        <p role="alert" id={problemId} className={PROBLEM_CLASS}>
          {said}
        </p>
      ) : null}
    </div>
  );
}
