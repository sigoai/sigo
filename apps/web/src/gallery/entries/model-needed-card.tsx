import type { ModelReadiness } from "@sigo/model-access/contract";
import { readinessFixCopy } from "@sigo/model-access/headless";

import { BotModelFixCard } from "../../features/bots/bot-model-fix-card.tsx";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

// ModelNeededCard (ADR-0070, Decision 0122, SIGO-807): covers keyRejected and outOfCredit states
// rendered through BotModelFixCard. Free-model variants (dailyUsedUp, routineNeedsKey) remain
// hidden per ADR-0057.

const noop = () => undefined;

const KEY_REJECTED_READINESS: ModelReadiness = {
  state: "credential_rejected",
  credentialId: "cred_anthropic_gallery",
  fix: { kind: "replace_key", credentialId: "cred_anthropic_gallery" },
  checkedAt: 1,
};

const OUT_OF_CREDIT_READINESS: ModelReadiness = {
  state: "limit_reached",
  credentialId: "cred_anthropic_gallery",
  fix: {
    kind: "add_credit",
    credentialId: "cred_anthropic_gallery",
    providerName: "Anthropic",
    billingUrl: "https://console.anthropic.com/settings/billing",
  },
  checkedAt: 1,
};

function ModelNeededCardGallery() {
  const keyRejectedCopy = readinessFixCopy(KEY_REJECTED_READINESS, {
    botName: "Iris",
    computerName: "this computer",
    providerName: "Anthropic",
  });
  const outOfCreditCopy = readinessFixCopy(OUT_OF_CREDIT_READINESS, {
    botName: "Iris",
    computerName: "this computer",
    providerName: "Anthropic",
  });

  return (
    <div className="flex w-160 max-w-full flex-col gap-6">
      {keyRejectedCopy && (
        <GalleryState title="Key rejected" code="kind=keyRejected">
          <BotModelFixCard copy={keyRejectedCopy} onAction={noop} onCopyCommand={noop} />
        </GalleryState>
      )}
      {outOfCreditCopy && (
        <GalleryState title="Out of credit" code="kind=outOfCredit">
          <BotModelFixCard copy={outOfCreditCopy} onAction={noop} onCopyCommand={noop} />
        </GalleryState>
      )}
    </div>
  );
}

export const modelNeededCardEntries = {
  "model-needed-card": { covers: [], render: ModelNeededCardGallery },
} satisfies GalleryGroup;
