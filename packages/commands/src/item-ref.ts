/** Kinds of Palette items (ADR-0065, GLOSSARY "Commands & navigation"). */
export const ITEM_KINDS = [
  "space",
  "terminal",
  "bot",
  "bot-conversation",
  "task",
  "label",
  "task-view",
  "project",
  "workspace",
  "document",
  "explainer",
  "computer",
  "settings-page",
  "command",
] as const;

export type ItemKind = (typeof ITEM_KINDS)[number];

/**
 * Typed reference to a Palette item: ids only, never names, so renames keep
 * Palette memory, Favorites, and bindings.
 */
export type ItemRef =
  | {
      readonly kind: "space";
      readonly environmentId: string;
      readonly coreId: string;
      readonly spaceId: string;
    }
  | {
      readonly kind: "terminal";
      readonly environmentId: string;
      readonly coreId: string;
      readonly address: string;
    }
  | { readonly kind: "bot"; readonly environmentId: string; readonly botId: string }
  /** A Bot's single, continuous Bot conversation (GLOSSARY), so the Bot's ids identify it. */
  | { readonly kind: "bot-conversation"; readonly environmentId: string; readonly botId: string }
  | { readonly kind: "task"; readonly workspaceId: string; readonly taskId: string }
  | { readonly kind: "label"; readonly workspaceId: string; readonly labelId: string }
  | { readonly kind: "task-view"; readonly workspaceId: string; readonly viewId: string }
  | { readonly kind: "project"; readonly workspaceId: string; readonly projectId: string }
  | { readonly kind: "workspace"; readonly workspaceId: string }
  | { readonly kind: "document"; readonly workspaceId: string; readonly documentId: string }
  | { readonly kind: "explainer"; readonly accountId: string; readonly explainerId: string }
  | { readonly kind: "computer"; readonly environmentId: string }
  | { readonly kind: "settings-page"; readonly pageId: string }
  | { readonly kind: "command"; readonly commandId: string };

export type ItemRefOf<Kind extends ItemKind> = Extract<ItemRef, { readonly kind: Kind }>;

function refIds(ref: ItemRef): readonly string[] {
  switch (ref.kind) {
    case "space":
      return [ref.environmentId, ref.coreId, ref.spaceId];
    case "terminal":
      return [ref.environmentId, ref.coreId, ref.address];
    case "bot":
    case "bot-conversation":
      return [ref.environmentId, ref.botId];
    case "task":
      return [ref.workspaceId, ref.taskId];
    case "label":
      return [ref.workspaceId, ref.labelId];
    case "task-view":
      return [ref.workspaceId, ref.viewId];
    case "project":
      return [ref.workspaceId, ref.projectId];
    case "workspace":
      return [ref.workspaceId];
    case "document":
      return [ref.workspaceId, ref.documentId];
    case "explainer":
      return [ref.accountId, ref.explainerId];
    case "computer":
      return [ref.environmentId];
    case "settings-page":
      return [ref.pageId];
    case "command":
      return [ref.commandId];
  }
}

/** Stable string identity of an Item ref, for dedupe, selection retention, and Palette memory keys. */
export function itemRefKey(ref: ItemRef): string {
  return JSON.stringify([ref.kind, ...refIds(ref)]);
}
