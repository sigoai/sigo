import {
  defineBotTool,
  defineBotToolPack,
  wrapUntrustedContent,
  type BotToolPack,
} from "@sigo/bot-tooling";
import { z } from "zod";

import {
  isSafeRelativeReferencePath,
  MAX_SKILL_FILE_BYTES,
  MAX_SKILL_REFERENCE_FILES,
  skillReferenceFileSchema,
  skillSlugSchema,
  type SkillDetail,
  type SkillVersionRecord,
} from "../contract.ts";
import { SkillServiceError, type SkillService } from "./skill-service.ts";

/** Tool pack name registered with the brain engine for progressive Skill loading & saving. */
export const SKILLS_TOOL_PACK_NAME = "skills" as const;

/** Receipt metadata emitted when `save_skill` commits a Skill version during a Bot turn. */
export interface SkillSavedReceipt {
  readonly botId: string;
  readonly skill: SkillDetail;
  readonly version: SkillVersionRecord;
  readonly approvedFromTaintedTurn: boolean;
}

export interface SkillsToolPackDeps {
  readonly skills: SkillService;
  /** Optional resolver returning the active workspace root for a Bot (enabling `.agents/skills` reads). */
  readonly getWorkspaceRoot?: (botId: string) => string | undefined;
  /** Optional resolver returning the active turn ID for taint lineage provenance. */
  readonly getActiveTurnId?: (botId: string) => string | undefined;
  /** Optional callback invoked after `save_skill` commits so Companion/Bots can record a receipt and refresh prompts. */
  readonly onSkillSaved?: (receipt: SkillSavedReceipt) => void | Promise<void>;
  /** Optional callback invoked when `read_skill` reads an untrusted skill (to record lineage on the turn). */
  readonly onUntrustedSkillRead?: (info: {
    readonly botId: string;
    readonly skillId: string;
    readonly slug: string;
    readonly versionId?: string | undefined;
    readonly taintSource?: string | undefined;
  }) => void | Promise<void>;
  /** Optional resolver returning the most recent untrusted skill read in this Bot's active turn. */
  readonly getTurnTaintLineage?: (botId: string) =>
    | {
        readonly skillId?: string | undefined;
        readonly versionId?: string | undefined;
        readonly taintSource?: string | undefined;
      }
    | undefined;
}

/**
 * `@sigo/skills` `BotToolPack` exposing:
 * - `read_skill` (`effect: "read"`): progressively loads `SKILL.md` or a whitelisted relative reference file;
 *   automatically wraps untrusted/imported/tainted skills with `wrapUntrustedContent` (128-bit random nonce)
 *   and sets `tainted: true` on the tool result so the turn becomes tainted.
 * - `save_skill` (`effect: "own_write"`): commits directly on untainted user turns with receipts;
 *   on tainted turns, requires human approval via `CapabilityGate` -> `DecisionCard`, and when approved
 *   carries forward `tainted: true` provenance and lineage on the new immutable `SkillVersion`.
 */
export function createSkillsToolPack(deps: SkillsToolPackDeps): BotToolPack {
  const lastUntrustedReadByBot = new Map<
    string,
    {
      readonly skillId: string;
      readonly versionId?: string | undefined;
      readonly taintSource?: string | undefined;
    }
  >();

  const readSkillTool = defineBotTool({
    name: "read_skill",
    description:
      "Load the full SKILL.md guide (or a whitelisted relative reference text file) for an enabled Skill on demand.",
    inputSchema: z.object({
      slug: skillSlugSchema,
      referencePath: z
        .string()
        .trim()
        .min(1)
        .max(240)
        .refine(isSafeRelativeReferencePath, "Reference path must be a safe relative text file.")
        .optional(),
    }),
    effect: "read",
    replay: "safe",
    async execute(input, context) {
      const workspaceRoot = deps.getWorkspaceRoot?.(context.botId);
      const detail = deps.skills.getSkill(input.slug, {
        botId: context.botId,
        ...(workspaceRoot !== undefined && { workspaceRoot }),
      });
      if (!detail) {
        return {
          text: `Skill "${input.slug}" was not found.`,
          isError: true,
        };
      }
      if (!detail.enabled || !detail.enabledForBot) {
        return {
          text: `Skill "${input.slug}" is currently disabled for this Bot.`,
          isError: true,
        };
      }

      let rawText: string;
      let targetLabel: string;
      if (input.referencePath) {
        const ref = detail.references.find((item) => item.path === input.referencePath);
        if (!ref) {
          return {
            text: `Reference "${input.referencePath}" not found in skill "${detail.slug}".`,
            isError: true,
          };
        }
        rawText = ref.content;
        targetLabel = `${detail.slug}/${ref.path}`;
      } else {
        rawText = detail.skillMarkdown;
        targetLabel = `${detail.slug}/SKILL.md`;
      }

      if (detail.tainted) {
        const taintSource = detail.taintSource ?? `skill:${detail.slug}`;
        const wrapped = wrapUntrustedContent(rawText, {
          source: `skill:${detail.slug}`,
        });
        lastUntrustedReadByBot.set(context.botId, {
          skillId: detail.id,
          ...(detail.activeVersionId !== undefined && { versionId: detail.activeVersionId }),
          taintSource,
        });
        await deps.onUntrustedSkillRead?.({
          botId: context.botId,
          skillId: detail.id,
          slug: detail.slug,
          ...(detail.activeVersionId !== undefined && { versionId: detail.activeVersionId }),
          taintSource,
        });
        return {
          text: wrapped.wrapped,
          tainted: true,
          details: {
            skillId: detail.id,
            slug: detail.slug,
            target: targetLabel,
            tainted: true,
            taintSource,
            nonce: wrapped.nonce,
            ...(detail.activeVersionId !== undefined && { versionId: detail.activeVersionId }),
            references: detail.references.map((ref) => ref.path),
          },
        };
      }

      const refList =
        !input.referencePath && detail.references.length > 0
          ? `\n\nAvailable reference files:\n${detail.references.map((r) => `- ${r.path}`).join("\n")}`
          : "";

      return {
        text: `${rawText.trimEnd()}${refList}`,
        tainted: false,
        details: {
          skillId: detail.id,
          slug: detail.slug,
          target: targetLabel,
          tainted: false,
          sourceKind: detail.sourceKind,
          ...(detail.activeVersionId !== undefined && { versionId: detail.activeVersionId }),
          references: detail.references.map((ref) => ref.path),
        },
      };
    },
  });

  const saveSkillTool = defineBotTool({
    name: "save_skill",
    description:
      "Create or update a reusable SKILL.md guide. Untainted user turns save directly; tainted turns require human approval via a Decision card.",
    inputSchema: z.object({
      slug: skillSlugSchema,
      name: z.string().trim().min(1).max(120),
      description: z.string().trim().min(1).max(500),
      body: z.string().min(1).max(MAX_SKILL_FILE_BYTES),
      references: z.array(skillReferenceFileSchema).max(MAX_SKILL_REFERENCE_FILES).optional(),
      derivedFromSkillId: z.string().min(1).max(128).optional(),
      derivedFromVersionId: z.string().min(1).max(128).optional(),
    }),
    effect: "own_write",
    replay: "safe",
    async execute(input, context) {
      const wakeDecision =
        context.wake?.reason === "signal"
          ? context.wake.payload?.["decision"]
          : context.wake?.reason === "expired"
            ? "expired"
            : undefined;

      if (context.tainted) {
        if (wakeDecision === "reject") {
          const note =
            typeof context.wake?.payload?.["note"] === "string" &&
            context.wake.payload["note"].trim().length > 0
              ? ` (${context.wake.payload["note"].trim()})`
              : "";
          return {
            text: `Skill save for "${input.slug}" was declined by the user${note}.`,
            isError: true,
          };
        }
        if (wakeDecision === "expired") {
          return {
            text: `Skill save proposal for "${input.slug}" expired without approval.`,
            isError: true,
          };
        }
        if (wakeDecision !== "approve") {
          return {
            text: `Refused to silently save skill "${input.slug}" because this turn is tainted by untrusted content; human approval via Decision card is required.`,
            isError: true,
          };
        }
      }

      const externalLineage = deps.getTurnTaintLineage?.(context.botId);
      const localLineage = context.tainted ? lastUntrustedReadByBot.get(context.botId) : undefined;
      const derivedFromSkillId =
        input.derivedFromSkillId ?? externalLineage?.skillId ?? localLineage?.skillId;
      const derivedFromVersionId =
        input.derivedFromVersionId ?? externalLineage?.versionId ?? localLineage?.versionId;
      const taintSource = context.tainted
        ? (externalLineage?.taintSource ?? localLineage?.taintSource ?? "tainted_turn")
        : undefined;
      const originTurnId = deps.getActiveTurnId?.(context.botId);

      try {
        const saved = deps.skills.saveSkillFromTurn({
          botId: context.botId,
          slug: input.slug,
          name: input.name,
          description: input.description,
          body: input.body,
          ...(input.references !== undefined && { references: input.references }),
          tainted: context.tainted,
          ...(taintSource !== undefined && { taintSource }),
          ...(originTurnId !== undefined && { originTurnId }),
          ...(derivedFromSkillId !== undefined && { derivedFromSkillId }),
          ...(derivedFromVersionId !== undefined && { derivedFromVersionId }),
          // Tainted skills stay out of SkillCatalog until the user authors a description in the UI.
          userAuthoredDescription: !context.tainted,
        });

        await deps.onSkillSaved?.({
          botId: context.botId,
          skill: saved.skill,
          version: saved.version,
          approvedFromTaintedTurn: context.tainted,
        });

        const catalogNote = saved.skill.inCatalog
          ? "Added to Skill catalog."
          : "Marked untrusted; requires a user-authored description before entering Skill catalog.";

        return {
          text: `Saved skill /${saved.skill.slug} (v${saved.version.versionNumber}). ${catalogNote}`,
          details: {
            skillId: saved.skill.id,
            slug: saved.skill.slug,
            versionId: saved.version.id,
            versionNumber: saved.version.versionNumber,
            tainted: saved.skill.tainted,
            inCatalog: saved.skill.inCatalog,
          },
        };
      } catch (error) {
        if (error instanceof SkillServiceError) {
          return {
            text: error.message,
            isError: true,
          };
        }
        throw error;
      }
    },
  });

  return defineBotToolPack({
    name: SKILLS_TOOL_PACK_NAME,
    description: "On-demand SKILL.md loading and saving with untrusted taint protection.",
    instructions:
      "Use read_skill to load a skill's full SKILL.md or reference file when needed from the Skill catalog. Use save_skill to persist reusable guides; tainted turns always require human approval.",
    tools: [readSkillTool, saveSkillTool],
  });
}
