import { InputRule } from "@tiptap/core";
import { TaskItem } from "@tiptap/extension-list";

/** `- ` has already made a list by the time `[ ] ` is typed, so this turns that one point into a checklist row. */
const CHECKBOX_IN_LIST_RE = /^\[([ x]?)\]\s$/u;

/**
 * A converted checklist row keeps its Yjs container and nested blocks. The owned mention replaces
 * the selected inline content, and the row renders and exports without a checkbox.
 */
export const CollabChecklistItem: typeof TaskItem = TaskItem.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      converted: { default: false, rendered: false, keepOnSplit: false },
    };
  },

  renderHTML(props) {
    return props.node.attrs["converted"] === true
      ? ["li", {}, 0]
      : (this.parent?.(props) ?? ["li", 0]);
  },

  renderMarkdown(node, helpers, context) {
    const result = this.parent?.(node, helpers, context) ?? "";
    return node.attrs?.["converted"] === true ? result.replace(/^- \[[ x]\] /u, "- ") : result;
  },

  addInputRules() {
    return [
      new InputRule({
        find: CHECKBOX_IN_LIST_RE,
        handler: ({ state, range, match }) => {
          const { $from } = state.selection;
          const itemDepth = $from.depth - 1;
          const taskList = state.schema.nodes["taskList"];
          if (
            !taskList ||
            itemDepth < 2 ||
            $from.node(itemDepth).type.name !== "listItem" ||
            $from.index(itemDepth) !== 0 ||
            $from.node(itemDepth - 1).type.name === "orderedList"
          )
            return null;
          state.tr
            .setNodeMarkup($from.before(itemDepth - 1), taskList)
            .setNodeMarkup($from.before(itemDepth), this.type, { checked: match[1] === "x" })
            .delete(range.from, range.to);
          return undefined;
        },
      }),
      ...(this.parent?.() ?? []),
    ];
  },

  addNodeView() {
    const create = this.parent?.();
    if (!create) return null;
    return (props) => {
      const view = create(props);
      const row = view.contentDOM?.parentElement;
      if (!row) return view;
      const checkbox = row.querySelector("label");
      if (!checkbox) return view;
      const showCheckbox = (converted: boolean) => {
        if (converted) {
          checkbox.remove();
          row.removeAttribute("data-checked");
          row.dataset["type"] = "converted-checklist-item";
        } else {
          if (!row.contains(checkbox)) row.insertBefore(checkbox, row.firstChild);
          row.dataset["type"] = "taskItem";
        }
      };
      showCheckbox(props.node.attrs["converted"] === true);
      return {
        ...view,
        update(node, decorations, innerDecorations) {
          if (!view.update?.(node, decorations, innerDecorations)) return false;
          showCheckbox(node.attrs["converted"] === true);
          return true;
        },
      };
    };
  },
}).configure({ nested: true });
