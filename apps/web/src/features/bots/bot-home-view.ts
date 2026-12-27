import type { BotDocumentKind } from "@sigo/bots/contract";

/** A page over Materials, with a way back to it. */
export type BotMaterialsPage =
  | { readonly kind: "document"; readonly doc: BotDocumentKind }
  | { readonly kind: "skill"; readonly slug: string }
  | { readonly kind: "importSkill" }
  | { readonly kind: "outsideList" }
  | { readonly kind: "outside"; readonly id: string; readonly fromList: boolean };

/** What a link asks of the Connectors of a Bot: to show them, or to add one. */
export const BOT_CONNECTORS_REQUESTS = ["show", "add"] as const;
export type BotConnectorsRequest = (typeof BOT_CONNECTORS_REQUESTS)[number];

/** What the link to a Bot page asks for, until it was done once. */
export interface BotHomeRequest {
  readonly connectors: BotConnectorsRequest | undefined;
  readonly outside?: string | undefined;
  readonly onTaken: () => void;
}

/** What Bot home shows: one of its tabs, or a page over the tab it was opened from (decision 0203). */
export type BotHomeView =
  | { readonly tab: "tasks" }
  | { readonly tab: "materials"; readonly page?: BotMaterialsPage }
  | {
      readonly tab: "settings";
      readonly page?: "guarantees";
      readonly connectors?: BotConnectorsRequest;
    };

export type BotHomeTab = BotHomeView["tab"];

/** A Bot that has been given no task yet starts with what it knows. */
export function firstBotHomeView(taskCount: number): BotHomeView {
  return { tab: taskCount > 0 ? "tasks" : "materials" };
}
