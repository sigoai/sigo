import type { ModelReadiness } from "@sigo/model-access/contract";
import { readinessFixCopy } from "@sigo/model-access/headless";

import { BottomNotice } from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";
import { BotDock } from "./bot-dock.tsx";

// ModelNeededCard (ADR-0070, decisions 0122 and 0220): what a Bot needs before it can answer, above its message field.

const noop = () => undefined;

const CREDENTIAL = "cred_anthropic_gallery";
const STATES: Readonly<Record<string, ModelReadiness>> = {
  signIn: {
    state: "sign_in_required",
    codingPlan: "claude-code",
    fix: { kind: "sign_in", codingPlan: "claude-code", command: "claude auth login" },
    checkedAt: 1,
  },
  notFound: {
    state: "not_found",
    codingPlan: "codex",
    fix: {
      kind: "install",
      codingPlan: "codex",
      command: "npm install -g @openai/codex",
      guideUrl: "https://developers.openai.com/codex/cli",
    },
    checkedAt: 1,
  },
  noModel: { state: "no_model", fix: { kind: "open_model_settings" }, checkedAt: 1 },
  keyRejected: {
    state: "credential_rejected",
    credentialId: CREDENTIAL,
    fix: { kind: "replace_key", credentialId: CREDENTIAL },
    checkedAt: 1,
  },
  outOfCredit: {
    state: "limit_reached",
    credentialId: CREDENTIAL,
    fix: {
      kind: "add_credit",
      credentialId: CREDENTIAL,
      providerName: "Anthropic",
      billingUrl: "https://console.anthropic.com/settings/billing",
    },
    checkedAt: 1,
  },
};

function ModelNeededCardGallery() {
  return (
    <div className="flex flex-col gap-6">
      {Object.entries(STATES).map(([kind, readiness]) => {
        const copy = readinessFixCopy(readiness, {
          botName: "Iris",
          computerName: "the Cloud computer",
          providerName: "Anthropic",
        });
        return (
          copy && (
            <GalleryState key={kind} title="What the Bot needs" code={`kind=${kind}`}>
              <BotDock>
                <BottomNotice
                  title={copy.title}
                  text={copy.body}
                  actions={copy.actions.map(({ label, primary }) => ({
                    label,
                    second: !primary,
                    run: noop,
                  }))}
                />
              </BotDock>
            </GalleryState>
          )
        );
      })}
    </div>
  );
}

export const modelNeededCardEntries = {
  "model-needed-card": { covers: [BottomNotice], render: ModelNeededCardGallery },
} satisfies GalleryGroup;
