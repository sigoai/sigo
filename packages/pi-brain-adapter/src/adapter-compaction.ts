// Compaction hook that mirrors verified constraints and advances the bot compaction epoch.
import type { Message } from "@earendil-works/pi-ai";
import type { CompactionMirrorPort, CompactionMirrorRecord } from "@sigo/bot-tooling";

import { serializeCompactionMessages } from "./adapter-utils.ts";
import type { resolveProviderRegistryBinding } from "./brain-provider-registry.ts";
import type { ConstraintCandidateExtractor } from "./compaction.ts";
import {
  defaultExtractConstraintCandidates,
  formatCompactionSummary,
  verifyConstraintCandidates,
} from "./compaction.ts";

export interface CompactionHookDeps {
  readonly conversationToBotId: Map<number, string>;
  readonly lastMirrorByBot: Map<string, CompactionMirrorRecord>;
  readonly botCompactionEpochs: Map<string, number>;
  readonly registryBinding: ReturnType<typeof resolveProviderRegistryBinding>;
  readonly compactionMirror: CompactionMirrorPort | undefined;
  readonly extractConstraintCandidates: ConstraintCandidateExtractor | undefined;
}

/** Build the mirrored summary and advance the epoch before Pi compacts the conversation. */
export async function runCompactionHook(
  deps: CompactionHookDeps,
  compaction: { readonly messages: readonly Message[]; readonly instructions?: string | undefined },
  api: { readonly conversationId: number | string; now(): number },
): Promise<{ kind: "summary"; summary: string } | undefined> {
  const botId = deps.conversationToBotId.get(Number(api.conversationId)) ?? "";
  if (!botId) return undefined;

  const transcriptText = serializeCompactionMessages(compaction.messages);
  const previous = deps.compactionMirror?.getLatest(botId) ?? deps.lastMirrorByBot.get(botId);
  const candidates = deps.extractConstraintCandidates
    ? await deps.extractConstraintCandidates({
        botId,
        transcriptText,
        ...(compaction.instructions !== undefined && { instructions: compaction.instructions }),
      })
    : defaultExtractConstraintCandidates(transcriptText);

  const now = api.now();
  const verifiedConstraints = verifyConstraintCandidates(
    candidates,
    transcriptText,
    now,
    previous?.constraints ?? [],
  );

  const summary = formatCompactionSummary({
    ...(previous !== undefined && { previousSummary: previous.summary }),
    transcriptText,
    constraints: verifiedConstraints,
    ...(compaction.instructions !== undefined && { instructions: compaction.instructions }),
  });

  const nextEpoch = (previous?.compactionEpoch ?? 0) + 1;
  const mirror: CompactionMirrorRecord = {
    botId,
    compactionEpoch: nextEpoch,
    summary,
    constraints: verifiedConstraints,
    updatedAt: now,
  };

  deps.lastMirrorByBot.set(botId, mirror);
  deps.botCompactionEpochs.set(botId, nextEpoch);
  deps.compactionMirror?.save(mirror);
  await deps.registryBinding.invalidateBotCliSessions(botId, nextEpoch);

  return { kind: "summary", summary };
}
