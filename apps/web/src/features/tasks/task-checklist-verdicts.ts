import { proseMirrorJsonToMarkdown } from "@sigo/collab/schema";
import { createStore, type ManagedStore } from "@sigo/state";
import { readTaskChecklist, type TaskDeliveryFinding } from "@sigo/tasks/contract";
import { Extension, type AnyExtension, type Editor, type NodeViewRenderer } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

import { canonicalItems, isSameChecklist } from "./task-checklist-answer.ts";

// Verdicts beside the checklist of a description that is being edited (TaskChecklist board, decision 0273). They are
// decorations: the shared document never has them, and the text of a row stays the text of the editor. This file only
// makes the places for them. `TaskChecklistInEditor` draws in those, with the parts that a Result uses too.

export type VerdictPart = "lead" | "trail" | "note" | "by";

export interface VerdictPlace {
  readonly key: string;
  readonly element: HTMLElement;
  readonly part: VerdictPart;
  /** Which item, in the order of the checklist. */
  readonly index: number;
}

export interface ChecklistVerdicts {
  /** The places that are in the page now. */
  readonly places: ManagedStore<readonly VerdictPlace[]>;
  /** Whether the checklist is the one that was answered. Undefined when nothing was. */
  readonly match: ManagedStore<{ readonly isMatch: boolean | undefined }>;
  /** Gives the extensions of the editor the places. */
  readonly withPlaces: (extensions: readonly AnyExtension[]) => AnyExtension[];
  /** What the newest result says. None takes the verdicts away. */
  readonly answer: (editor: Editor | null, findings: readonly TaskDeliveryFinding[]) => void;
}

interface VerdictState {
  readonly findings: readonly TaskDeliveryFinding[];
  /** The items that the agent was given, in canonical words. */
  readonly given: readonly string[];
  /** Undefined when there is nothing to compare. */
  readonly isMatch: boolean | undefined;
  readonly decorations: DecorationSet;
}

interface ChecklistRow {
  readonly pos: number;
  readonly node: ProseMirrorNode;
  /** Where the outermost list that it is in ends. */
  readonly listEnd: number;
}

const NO_FINDINGS: readonly TaskDeliveryFinding[] = [];
const LISTS = new Set(["taskList", "bulletList", "orderedList"]);
/** Their Markdown starts with a mark of its own, so an item in one is not an item of the checklist. */
const NOT_A_CHECKLIST = new Set(["blockquote", "callout", "table"]);
const key = new PluginKey<VerdictState>("sigoChecklistVerdicts");

/** Nodes never change, so a row that nobody edits is written only once. */
const wordsOf = new WeakMap<ProseMirrorNode, string>();

function rowWords({ firstChild }: ProseMirrorNode): string {
  if (!firstChild) return "";
  const known = wordsOf.get(firstChild);
  if (known !== undefined) return known;
  const markdown = proseMirrorJsonToMarkdown({
    type: "doc",
    content: [
      {
        type: "taskList",
        content: [
          { type: "taskItem", attrs: { checked: false }, content: [firstChild.toJSON() as object] },
        ],
      },
    ],
  });
  const words = (readTaskChecklist(markdown)[0] ?? "").split(/\s+/u).filter(Boolean).join(" ");
  wordsOf.set(firstChild, words);
  return words;
}

/** The rows that `readTaskChecklist` reads from the Markdown of this document. */
function checklistRows(doc: ProseMirrorNode): readonly ChecklistRow[] {
  const rows: ChecklistRow[] = [];
  const visit = (parent: ProseMirrorNode, start: number, outerEnd: number | undefined) => {
    parent.forEach((node, offset) => {
      const pos = start + offset;
      const { name } = node.type;
      if (node.isTextblock || node.isAtom || NOT_A_CHECKLIST.has(name)) return;
      const listEnd = outerEnd ?? (LISTS.has(name) ? pos + node.nodeSize : undefined);
      if (name === "taskItem" && node.attrs["converted"] !== true && rowWords(node))
        rows.push({ pos, node, listEnd: listEnd ?? pos + node.nodeSize });
      visit(node, pos + 1, listEnd);
    });
  };
  visit(doc, 0, undefined);
  return rows;
}

function createElement(tag: "span" | "div", part: VerdictPart): HTMLElement {
  const element = document.createElement(tag);
  element.contentEditable = "false";
  element.dataset["verdictPart"] = part;
  return element;
}

function createPlaces() {
  const places = createStore<readonly VerdictPlace[]>(() => []);
  let made = 0;
  const remove = (element: Node) => {
    const before = places.getState();
    const after = before.filter((place) => place.element !== element);
    if (after.length !== before.length) places.setState(after, true);
  };
  const add = (element: HTMLElement, part: VerdictPart, index: number) => {
    const before = places.getState();
    if (before.some((it) => it.element === element && it.index === index)) return;
    made += 1;
    const place = { key: String(made), element, part, index };
    places.setState([...before.filter((it) => it.element !== element), place], true);
  };
  /** A block of its own between those of the text. The same one stays while its key does. */
  const widget = (pos: number, part: VerdictPart, index: number, name: string) =>
    Decoration.widget(
      pos,
      () => {
        const element = createElement("div", part);
        add(element, part, index);
        return element;
      },
      { key: name, side: -1, ignoreSelection: true, stopEvent: () => true, destroy: remove },
    );
  return { places, add, remove, widget };
}

type Places = ReturnType<typeof createPlaces>;

function readState(
  doc: ProseMirrorNode,
  findings: readonly TaskDeliveryFinding[],
  given: readonly string[],
  places: Places,
): VerdictState {
  if (findings.length === 0)
    return { findings, given, isMatch: undefined, decorations: DecorationSet.empty };
  const rows = checklistRows(doc);
  const isMatch = isSameChecklist(
    rows.map(({ node }) => rowWords(node)),
    given,
  );
  if (!isMatch) return { findings, given, isMatch, decorations: DecorationSet.empty };
  const decorations = rows.flatMap(({ pos, node }, index) => {
    const { finding, note } = findings[index] ?? {};
    return [
      Decoration.node(pos, pos + node.nodeSize, {}, { finding, index }),
      ...(note && node.firstChild
        ? [
            places.widget(
              pos + 1 + node.firstChild.nodeSize,
              "note",
              index,
              `note:${String(index)}`,
            ),
          ]
        : []),
    ];
  });
  const last = rows.at(-1);
  if (last) decorations.push(places.widget(last.listEnd, "by", rows.length - 1, "by"));
  return { findings, given, isMatch, decorations: DecorationSet.create(doc, decorations) };
}

/** The checkbox stays where it is in the row, and the stylesheet draws it at the end: it is the tick of a person. */
function withVerdict(create: NodeViewRenderer, places: Places): NodeViewRenderer {
  return (props) => {
    const view = create(props);
    const row = view.dom;
    const content = view.contentDOM;
    if (!(row instanceof HTMLElement) || !content) return view;
    const lead = createElement("span", "lead");
    const trail = createElement("span", "trail");
    const draw = (decorations: readonly { readonly spec?: unknown }[]) => {
      const spec = decorations
        .map((it) => it.spec as { finding?: string; index?: number } | undefined)
        .find((it) => it?.finding !== undefined);
      if (spec?.finding === undefined || spec.index === undefined) {
        delete row.dataset["verdict"];
        for (const element of [lead, trail]) {
          element.remove();
          places.remove(element);
        }
        return;
      }
      row.dataset["verdict"] = spec.finding;
      if (!row.contains(lead)) row.prepend(lead);
      if (!row.contains(trail)) row.append(trail);
      places.add(lead, "lead", spec.index);
      places.add(trail, "trail", spec.index);
    };
    const isVerdict = (target: EventTarget | null) =>
      target instanceof Node && (lead.contains(target) || trail.contains(target));
    draw(props.decorations);
    return {
      ...view,
      update(node, decorations, innerDecorations) {
        if (!view.update?.(node, decorations, innerDecorations)) return false;
        draw(decorations);
        return true;
      },
      stopEvent: (event) => isVerdict(event.target) || (view.stopEvent?.(event) ?? false),
      ignoreMutation: (mutation) =>
        isVerdict(mutation.target) || (view.ignoreMutation?.(mutation) ?? false),
      destroy() {
        places.remove(lead);
        places.remove(trail);
        view.destroy?.();
      },
    };
  };
}

const matchIn = ({ state }: EditorView) => ({ isMatch: key.getState(state)?.isMatch });

export function createChecklistVerdicts(): ChecklistVerdicts {
  const places = createPlaces();
  const match = createStore<{ readonly isMatch: boolean | undefined }>(() => ({
    isMatch: undefined,
  }));
  let current = NO_FINDINGS;
  const plugin = () =>
    new Plugin<VerdictState>({
      key,
      state: {
        init: (_config, { doc }) => readState(doc, current, canonicalItems(current), places),
        apply(transaction, before) {
          const next = transaction.getMeta(key) as readonly TaskDeliveryFinding[] | undefined;
          if (!next && (!transaction.docChanged || before.isMatch === undefined)) return before;
          return next
            ? readState(transaction.doc, next, canonicalItems(next), places)
            : readState(transaction.doc, before.findings, before.given, places);
        },
      },
      props: { decorations: (state) => key.getState(state)?.decorations },
      view(view) {
        match.setState(matchIn(view), true);
        return { update: (next) => match.setState(matchIn(next), true) };
      },
    });
  return {
    places: places.places,
    match,
    withPlaces: (extensions) => [
      ...extensions.map((extension) =>
        extension.name === "taskItem"
          ? extension.extend({
              addNodeView(this: { readonly parent?: (() => NodeViewRenderer | null) | undefined }) {
                const create = this.parent?.();
                return create ? withVerdict(create, places) : null;
              },
            })
          : extension,
      ),
      Extension.create({
        name: "sigoChecklistVerdicts",
        addProseMirrorPlugins: () => [plugin()],
      }),
    ],
    answer(editor, findings) {
      if (current === findings) return;
      current = findings;
      if (!editor || editor.isDestroyed) return;
      editor.view.dispatch(editor.state.tr.setMeta(key, findings).setMeta("addToHistory", false));
    },
  };
}
