import type { BotDocumentKind } from "@sigo/bots/contract";

/** A page over Materials, with a way back to it. */
export type BotMaterialsPage =
  | { readonly kind: "document"; readonly doc: BotDocumentKind }
  | { readonly kind: "skill"; readonly slug: string }
  | { readonly kind: "importSkill" };

/** What Bot home shows: one of its tabs, or a page over the tab it was opened from (decision 0203). */
export type BotHomeView =
  | { readonly tab: "tasks" }
  | { readonly tab: "materials"; readonly page?: BotMaterialsPage }
  | { readonly tab: "settings"; readonly page?: "guarantees" };

export type BotHomeTab = BotHomeView["tab"];

/** A Bot that has been given no task yet starts with what it knows. */
export function firstBotHomeView(taskCount: number): BotHomeView {
  return { tab: taskCount > 0 ? "tasks" : "materials" };
}
