import { createCollabExtensions, markdownToProseMirrorJson } from "@sigo/collab/schema";
import { MAX_TASK_COMMENT_LENGTH } from "@sigo/tasks/contract";
import type { Editor } from "@tiptap/core";
import { Placeholder, UndoRedo } from "@tiptap/extensions";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { EditorContent, useEditor } from "@tiptap/react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import { Button, cn } from "../../ui/index.ts";
import { TableControlsToolbar, withCollabBlockViews } from "../documents/collab-block-views.tsx";
import { collabCodeHighlightPluginKey } from "../documents/collab-code-highlight.ts";
import { DocumentSlashMenu } from "../documents/document-slash-menu.tsx";
import { useSlashMenu } from "../documents/use-slash-menu.ts";
import { isAppleTaskKeyboard, isTaskComposingKey } from "../tasks/task-undo-stack.ts";
import { commentMarkdown } from "./comment-text.ts";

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
  readonly autoFocus?: boolean | undefined;
}

const BUTTON_CLASS = "h-7 gap-1.75 px-3 text-body";
const PROBLEM_CLASS = "mt-2 mb-0 text-body leading-5 text-danger";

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

/** The field for a comment, a reply, or an edit, for one person (TaskActivity board, decision 0215). */
export function CommentComposer({
  label,
  value,
  onValueChange,
  submitLabel,
  onSubmit,
  onCancel,
  problem,
  autoFocus = false,
}: CommentComposerProps) {
  const container = useRef<HTMLDivElement>(null);
  const problemId = useId();
  const [focused, setFocused] = useState(false);
  const [inTable, setInTable] = useState(false);
  const slash = useSlashMenu({ containerRef: container });
  /** The text the editor holds, which `value` follows a render later. */
  const held = useRef(value);

  const length = value.trim().length;
  const excess = length - MAX_TASK_COMMENT_LENGTH;
  const sendable = length > 0 && excess <= 0;
  const open = focused || length > 0;

  function submit() {
    const markdown = held.current.trim();
    if (markdown.length === 0 || markdown.length > MAX_TASK_COMMENT_LENGTH) return;
    onSubmit(markdown);
  }

  /**
   * Posts with Cmd+Enter. The key belongs to the field while it has the focus, also when there is nothing to
   * send (rule A7). It is taken before the editor sees it: in WebKit the editor drops every Enter that
   * comes right after an input method is done, and people post what they have just composed.
   */
  function onPostKey(event: ReactKeyboardEvent) {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    if (isTaskComposingKey(event.nativeEvent)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) submit();
  }

  function onKeyDown(event: KeyboardEvent): boolean {
    if (isTaskComposingKey(event)) return false;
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

  function onChange(editor: Editor) {
    const markdown = commentMarkdown(editor.state.doc);
    if (markdown === held.current) return;
    held.current = markdown;
    onValueChange(markdown);
  }

  function onSelection(editor: Editor) {
    slash.sync(editor);
    setInTable(editor.isActive("table"));
  }

  const handlers = useRef({ onKeyDown, onChange, onSelection });
  useEffect(() => {
    handlers.current = { onKeyDown, onChange, onSelection };
  });

  const [extensions] = useState(() => [
    ...withCollabBlockViews(createCollabExtensions(), { serviceOrigin: "", getToken: undefined }),
    UndoRedo,
    Placeholder.configure({ placeholder: label }),
  ]);
  const editor = useEditor({
    extensions,
    ...(value && { content: markdownToProseMirrorJson(value) }),
    ...(autoFocus && { autofocus: "end" as const }),
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": label,
        "data-slot": "comment-editor",
      },
      handleKeyDown: (_view, event) => handlers.current.onKeyDown(event),
      handleDrop: (_view, event) => {
        // A browser opens a dropped file in place of the page, and the text with it.
        const hasFiles = (event.dataTransfer?.files.length ?? 0) > 0;
        if (hasFiles) event.preventDefault();
        return hasFiles;
      },
    },
    onUpdate: ({ editor: current }) => {
      handlers.current.onChange(current);
      handlers.current.onSelection(current);
    },
    onSelectionUpdate: ({ editor: current }) => handlers.current.onSelection(current),
  });

  // Another text came from outside: the draft was sent, discarded, or given back.
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || value === held.current) return;
    const written = held.current;
    held.current = value;
    if (written && value.endsWith(written))
      insertBefore(editor, value.slice(0, -written.length).trimEnd());
    else replaceText(editor, value);
  }, [editor, value]);

  function onBlur(event: FocusEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
  }

  return (
    <div
      ref={container}
      data-slot="comment-composer"
      className="relative"
      onKeyDownCapture={onPostKey}
      onFocus={() => setFocused(true)}
      onBlur={onBlur}
    >
      <div data-open={open} className="sigo-comment-field rounded-row bg-fill-faint">
        {inTable && focused && (
          <div className="px-2 pt-2">
            <TableControlsToolbar editor={editor} readOnly={false} />
          </div>
        )}
        <div className="sigo-collab-editor sigo-comment-text">
          <EditorContent editor={editor} />
        </div>
        {open && (
          <div className="flex items-center justify-end gap-1.5 p-2">
            {onCancel && (
              <Button variant="ghost" className={BUTTON_CLASS} onClick={onCancel}>
                Cancel
              </Button>
            )}
            <Button
              variant="secondary"
              className={cn(BUTTON_CLASS, "disabled:text-fg-disabled disabled:opacity-100")}
              disabled={!sendable}
              aria-describedby={excess > 0 || problem ? problemId : undefined}
              aria-keyshortcuts={isAppleTaskKeyboard ? "Meta+Enter" : "Control+Enter"}
              onClick={() => {
                submit();
                // The button has nothing to do now. The next thought goes in the field.
                editor?.commands.focus();
              }}
            >
              {submitLabel}
              <span aria-hidden="true" className={cn("text-label", sendable && "text-fg-muted")}>
                {isAppleTaskKeyboard ? "\u2318\u23ce" : "Ctrl\u23ce"}
              </span>
            </Button>
          </div>
        )}
      </div>
      {slash.menuProps && <DocumentSlashMenu {...slash.menuProps} describeItems />}
      {excess > 0 ? (
        <p role="alert" id={problemId} className={PROBLEM_CLASS}>
          {`Too long to post. A comment can have up to ${MAX_TASK_COMMENT_LENGTH.toLocaleString("en-US")} characters. `}
          {/* Said once, not again with every key. */}
          <span aria-live="off">{`Remove ${excess.toLocaleString("en-US")}.`}</span>
        </p>
      ) : problem ? (
        <p role="alert" id={problemId} className={PROBLEM_CLASS}>
          {problem}
        </p>
      ) : null}
    </div>
  );
}
