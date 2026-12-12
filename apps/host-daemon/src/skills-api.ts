import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";

import {
  wrapUntrustedContent,
  type BrainEnginePort,
  type BrainPromptSection,
} from "@sigo/bot-tooling";
import type { BotDecisionAnswer, BotDecisionCardView, BotSummary } from "@sigo/bots/contract";
import type { BotService, PreprocessedUserMessage } from "@sigo/bots/server";
import type { GateDecisionParkedInfo } from "@sigo/pi-brain-adapter";
import {
  deleteSkillRequestSchema,
  discoverCheckoutSkillsRequestSchema,
  executeRevocationRequestSchema,
  exportSkillRequestSchema,
  forkOfficialSkillRequestSchema,
  getSkillCatalogRequestSchema,
  getSkillRequestSchema,
  importSkillRequestSchema,
  listSkillsRequestSchema,
  listSkillVersionsRequestSchema,
  parseSlashSkillInvocation,
  previewRevocationRequestSchema,
  saveSkillRequestSchema,
  SKILL_API_PATHS,
  toggleSkillRequestSchema,
} from "@sigo/skills/contract";
import { SkillServiceError, type SkillSavedReceipt, type SkillService } from "@sigo/skills/server";
import { z } from "zod";

import type { BotRuntimeApiOptions } from "./api-context.ts";
import type { BotScopeRoute } from "./bot-route-auth.ts";
import { createBotScopeRoute } from "./bot-route-auth.ts";
import { reject, send } from "./http-io.ts";

function handleSkillError(response: ServerResponse, error: unknown): void {
  if (error instanceof SkillServiceError) {
    if (error.code === "skill_not_found") return reject(response, 404, error.code);
    if (
      error.code === "official_skill_read_only" ||
      error.code === "checkout_skill_read_only" ||
      error.code === "slug_conflict"
    ) {
      return reject(response, 409, error.code);
    }
    return reject(response, 400, error.code);
  }
  throw error;
}

async function refreshAffectedBots(options: BotRuntimeApiOptions, botId?: string): Promise<void> {
  if (botId) {
    await options.bots.refreshBotPrompt(botId);
    return;
  }
  for (const bot of options.bots.listBots()) {
    await options.bots.refreshBotPrompt(bot.id);
  }
}

function skillRoute(
  action: (response: ServerResponse, options: BotRuntimeApiOptions, body: unknown) => Promise<void>,
): BotScopeRoute {
  return createBotScopeRoute((_req, response, options, body) => action(response, options, body));
}

/** Routes for `@sigo/skills`: Official skills, SKILL.md sync, fork, import/export, checkout discovery, and cascade revocation. */
export const SKILL_ROUTES: Readonly<Record<string, BotScopeRoute>> = {
  [SKILL_API_PATHS.list]: skillRoute(async (res, options, body) => {
    const parsed = listSkillsRequestSchema.safeParse(body ?? {});
    if (!parsed.success) return reject(res, 400, "invalid_request");
    const skills = options.skills.listSkills(parsed.data);
    const catalog = options.skills.getSkillCatalog(parsed.data);
    return send(res, 200, { skills, catalog });
  }),

  [SKILL_API_PATHS.get]: skillRoute(async (res, options, body) => {
    const parsed = getSkillRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    const skill = options.skills.getSkill(parsed.data.slugOrId, {
      ...(parsed.data.botId !== undefined && { botId: parsed.data.botId }),
      ...(parsed.data.checkoutRoot !== undefined && { checkoutRoot: parsed.data.checkoutRoot }),
    });
    if (!skill) return reject(res, 404, "skill_not_found");
    return send(res, 200, { skill });
  }),

  [SKILL_API_PATHS.save]: skillRoute(async (res, options, body) => {
    const parsed = saveSkillRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      const saved = options.skills.saveSkill(parsed.data);
      await refreshAffectedBots(options, parsed.data.botId);
      return send(res, 200, saved);
    } catch (error) {
      return handleSkillError(res, error);
    }
  }),

  [SKILL_API_PATHS.delete]: skillRoute(async (res, options, body) => {
    const parsed = deleteSkillRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    const deleted = options.skills.deleteSkill(parsed.data.skillId);
    if (!deleted) return reject(res, 404, "skill_not_found");
    await refreshAffectedBots(options);
    return send(res, 200, { deleted: true, skillId: parsed.data.skillId });
  }),

  [SKILL_API_PATHS.toggle]: skillRoute(async (res, options, body) => {
    const parsed = toggleSkillRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      const skill = options.skills.toggleSkill(parsed.data);
      await refreshAffectedBots(options, parsed.data.botId);
      return send(res, 200, { skill });
    } catch (error) {
      return handleSkillError(res, error);
    }
  }),

  [SKILL_API_PATHS.forkOfficial]: skillRoute(async (res, options, body) => {
    const parsed = forkOfficialSkillRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      const forked = options.skills.forkOfficialSkill(parsed.data);
      await refreshAffectedBots(options, parsed.data.botId);
      return send(res, 200, forked);
    } catch (error) {
      return handleSkillError(res, error);
    }
  }),

  [SKILL_API_PATHS.importSkill]: skillRoute(async (res, options, body) => {
    const parsed = importSkillRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      const imported = options.skills.importSkill(parsed.data);
      await refreshAffectedBots(options, parsed.data.botId);
      return send(res, 200, imported);
    } catch (error) {
      return handleSkillError(res, error);
    }
  }),

  [SKILL_API_PATHS.exportSkill]: skillRoute(async (res, options, body) => {
    const parsed = exportSkillRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      const exported = options.skills.exportSkill(
        parsed.data.slugOrId,
        parsed.data.targetDirectory,
      );
      return send(res, 200, exported);
    } catch (error) {
      return handleSkillError(res, error);
    }
  }),

  [SKILL_API_PATHS.previewRevocation]: skillRoute(async (res, options, body) => {
    const parsed = previewRevocationRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    const preview = options.skills.previewCascadeRevocation(
      parsed.data.skillId,
      parsed.data.versionId,
    );
    if (!preview) return reject(res, 404, "skill_not_found");
    return send(res, 200, { preview });
  }),

  [SKILL_API_PATHS.executeRevocation]: skillRoute(async (res, options, body) => {
    const parsed = executeRevocationRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    const result = options.skills.executeCascadeRevocation(parsed.data);
    if (!result) return reject(res, 404, "skill_not_found");
    await refreshAffectedBots(options);
    return send(res, 200, { result });
  }),

  [SKILL_API_PATHS.listVersions]: skillRoute(async (res, options, body) => {
    const parsed = listSkillVersionsRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    return send(res, 200, { versions: options.skills.listVersions(parsed.data.skillId) });
  }),

  [SKILL_API_PATHS.discoverCheckout]: skillRoute(async (res, options, body) => {
    const parsed = discoverCheckoutSkillsRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    const skills = options.skills.discoverCheckoutSkills(parsed.data.checkoutRoot);
    return send(res, 200, { checkoutRoot: parsed.data.checkoutRoot, skills });
  }),

  [SKILL_API_PATHS.catalog]: skillRoute(async (res, options, body) => {
    const parsed = getSkillCatalogRequestSchema.safeParse(body ?? {});
    if (!parsed.success) return reject(res, 400, "invalid_request");
    const catalog = options.skills.getSkillCatalog(parsed.data);
    return send(res, 200, { catalog });
  }),
};

const argsRecordSchema = z.record(z.string(), z.unknown());

function summarizeTaintedWriteProposal(info: GateDecisionParkedInfo): {
  readonly title: string;
  readonly ruleLabel: string;
  readonly actionCommand: string;
  readonly detail: string;
} {
  const parsedArgs = argsRecordSchema.safeParse(info.payload["args"]);
  const args: Record<string, unknown> = parsedArgs.success ? parsedArgs.data : {};
  if (info.toolName === "bot_update_memory") {
    const entry = typeof args["entry"] === "string" ? args["entry"].trim() : "Update MEMORY.md";
    return {
      title: "Approve MEMORY.md update from untrusted turn",
      ruleLabel: "Untrusted content taint guard",
      actionCommand: `MEMORY.md += ${entry.slice(0, 400)}`,
      detail:
        "This turn processed untrusted external content. Approve only if you trust this note in MEMORY.md.",
    };
  }
  if (info.toolName === "save_skill") {
    const slug = typeof args["slug"] === "string" ? args["slug"].trim() : "skill";
    const description = typeof args["description"] === "string" ? args["description"].trim() : "";
    return {
      title: `Approve skill /${slug} from untrusted turn`,
      ruleLabel: "Untrusted content taint guard",
      actionCommand: description
        ? `save_skill /${slug} — ${description.slice(0, 300)}`
        : `save_skill /${slug}`,
      detail:
        "This turn processed untrusted content. Approving saves an untrusted SkillVersion; you can still review or cascade-revoke it later.",
    };
  }
  return {
    title: `Approve ${info.toolName} from untrusted turn`,
    ruleLabel: "Untrusted content taint guard",
    actionCommand: `${info.toolName}(${JSON.stringify(args).slice(0, 300)})`,
    detail: "This turn processed untrusted external content and requires explicit human approval.",
  };
}

/** Turn-scoped taint lineage remembered when an untrusted skill is read or slash-invoked. */
export interface TurnTaintLineage {
  readonly skillId?: string | undefined;
  readonly versionId?: string | undefined;
  readonly taintSource?: string | undefined;
}

/** Return type of `createSkillsBotBridge`. */
export interface SkillsBotBridge {
  getPromptSections(bot: BotSummary): readonly BrainPromptSection[];
  onBotCreated(bot: BotSummary): void;
  onBotDeleted(botId: string): void;
  onUntrustedSkillRead(info: {
    readonly botId: string;
    readonly skillId: string;
    readonly slug: string;
    readonly versionId?: string | undefined;
    readonly taintSource?: string | undefined;
  }): void;
  getTurnTaintLineage(botId: string): TurnTaintLineage | undefined;
  onSkillSaved(receipt: SkillSavedReceipt): Promise<void>;
  preprocessUserMessage(input: {
    readonly bot: BotSummary;
    readonly text: string;
    readonly turnId: string;
  }): PreprocessedUserMessage | undefined;
  onGateDecisionParked(info: GateDecisionParkedInfo): Promise<void>;
  onDecisionSettled(card: BotDecisionCardView, answer: BotDecisionAnswer): Promise<void>;
}

/**
 * Host daemon composition bridge wiring `@sigo/skills`, `@sigo/bots`, and `@sigo/pi-brain-adapter`
 * without introducing horizontal imports between bounded contexts (ADR-0031).
 */
export function createSkillsBotBridge(deps: {
  readonly skills: SkillService;
  readonly getBots: () => BotService | undefined;
  readonly getEngine: () => BrainEnginePort | undefined;
}): SkillsBotBridge {
  const turnTaintLineage = new Map<string, TurnTaintLineage>();

  return {
    getPromptSections(bot: BotSummary): readonly BrainPromptSection[] {
      const catalog = deps.skills.getSkillCatalog({ botId: bot.id });
      if (!catalog.promptText) return [];
      return [{ key: "skill_catalog", content: catalog.promptText }];
    },

    onBotCreated(bot: BotSummary): void {
      deps.skills.bindPresetOfficialSkill(bot.id, bot.preset);
    },

    onBotDeleted(botId: string): void {
      turnTaintLineage.delete(botId);
      deps.skills.deleteBotBindings(botId);
    },

    onUntrustedSkillRead(info: {
      readonly botId: string;
      readonly skillId: string;
      readonly slug: string;
      readonly versionId?: string | undefined;
      readonly taintSource?: string | undefined;
    }): void {
      turnTaintLineage.set(info.botId, {
        skillId: info.skillId,
        ...(info.versionId !== undefined && { versionId: info.versionId }),
        ...(info.taintSource !== undefined && { taintSource: info.taintSource }),
      });
    },

    getTurnTaintLineage(botId: string) {
      return turnTaintLineage.get(botId);
    },

    async onSkillSaved(receipt: SkillSavedReceipt): Promise<void> {
      const bots = deps.getBots();
      if (!bots) return;
      const trustNote = receipt.skill.tainted ? " (untrusted)" : "";
      await bots.recordActivityEntry(receipt.botId, {
        kind: "skill_receipt",
        id: `skrec_${randomUUID().slice(0, 12)}`,
        summary: `Saved skill /${receipt.skill.slug} v${receipt.version.versionNumber}${trustNote}`,
        skillSlug: receipt.skill.slug,
        versionNumber: receipt.version.versionNumber,
        tainted: receipt.skill.tainted,
        createdAt: receipt.version.createdAt,
      });
    },

    preprocessUserMessage(input: {
      readonly bot: BotSummary;
      readonly text: string;
      readonly turnId: string;
    }): PreprocessedUserMessage | undefined {
      // Fresh user turn resets any previous turn's lineage unless this turn loads a tainted skill.
      turnTaintLineage.delete(input.bot.id);
      const invocation = parseSlashSkillInvocation(input.text);
      if (!invocation) return undefined;
      const detail = deps.skills.getSkill(invocation.slug, { botId: input.bot.id });
      if (!detail || !detail.enabled || !detail.enabledForBot) return undefined;

      if (detail.tainted) {
        const taintSource = detail.taintSource ?? `skill:${detail.slug}`;
        const wrapped = wrapUntrustedContent(detail.skillMarkdown, {
          source: `skill:${detail.slug}`,
        });
        turnTaintLineage.set(input.bot.id, {
          skillId: detail.id,
          ...(detail.activeVersionId !== undefined && { versionId: detail.activeVersionId }),
          taintSource,
        });
        const tail = invocation.args ? `\n\nUser request: ${invocation.args}` : "";
        return {
          content: `[Invoked skill /${detail.slug} (${detail.name})]\n\n${wrapped.wrapped}${tail}`,
          tainted: true,
          taintSource,
        };
      }

      const tail = invocation.args ? `\n\nUser request: ${invocation.args}` : "";
      return {
        content: `[Invoked skill /${detail.slug} (${detail.name})]\n\n${detail.skillMarkdown}${tail}`,
        tainted: false,
      };
    },

    async onGateDecisionParked(info: GateDecisionParkedInfo): Promise<void> {
      const bots = deps.getBots();
      if (!bots) return;
      const summary = summarizeTaintedWriteProposal(info);
      bots.openDecisionCard({
        botId: info.botId,
        kind: "guardrail",
        intentKey: info.signalKey,
        payload: {
          title: summary.title,
          ruleId:
            info.payload["reason"] === "tainted_turn_write" ? "tainted_write" : "capability_gate",
          ruleLabel: summary.ruleLabel,
          actionCommand: summary.actionCommand,
          detail: summary.detail,
          signalKey: info.signalKey,
          toolName: info.toolName,
        },
        ...(info.expiresAt !== undefined && { expiresAt: info.expiresAt }),
      });
    },

    async onDecisionSettled(card: BotDecisionCardView, answer: BotDecisionAnswer): Promise<void> {
      if (card.kind !== "guardrail") return;
      const signalKey = card.payload.signalKey;
      if (!signalKey) return;
      const engine = deps.getEngine();
      if (!engine) return;
      const inspection = await engine.inspectBot(card.botId);
      const parked = inspection.parkedTools.find((item) => item.signalKey === signalKey);
      if (!parked) return;
      const decision = "decision" in answer ? answer.decision : "reject";
      const note = "note" in answer && typeof answer.note === "string" ? answer.note : undefined;
      await engine.deliverSignal({
        taskId: parked.taskId,
        signalKey,
        payload: {
          decision,
          ...(note !== undefined && { note }),
        },
      });
    },
  };
}
