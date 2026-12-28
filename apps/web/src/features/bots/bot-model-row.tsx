import { botModelChoice, keyName } from "@sigo/model-access/headless";

import {
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "../../ui/index.ts";
import { ProviderFix, type BotModelProvider } from "./bot-model-rows.tsx";
import {
  BOT_SETTINGS_PILL_ACTION_CLASS,
  BotSettingsChoice,
  BotSettingsMenuRow,
} from "./bot-settings-section.tsx";
import type { BotModel } from "./use-bot-model.ts";

/**
 * `Model` (DeskBotMaterials `view=settings|settingsWith|settingsFix`, decision 0220): every plan and key that can
 * answer now, each with the model it uses. The long list of models is one press further.
 */
export function BotModelRow({
  model,
  computerLabel,
  onOpenModels,
}: {
  readonly model: BotModel;
  readonly computerLabel: string;
  readonly onOpenModels: () => void;
}) {
  const { overview } = model;
  if (!overview) {
    return (
      <BotSettingsMenuRow
        title="Model"
        slot="bot-model-menu"
        value={model.isError ? "" : "…"}
        problem={model.isError ? "Could not load this" : undefined}
        disabled={!model.isError}
      >
        <DropdownMenuItem onSelect={() => void model.refetch()}>Try again</DropdownMenuItem>
      </BotSettingsMenuRow>
    );
  }

  const { plan, credential, value: name, problem } = botModelChoice(overview, computerLabel);
  const chosen: BotModelProvider = plan
    ? { kind: "plan", plan }
    : credential && { kind: "key", credential };
  const plans = overview.codingPlans.filter(
    (item) => item === plan || item.readiness.state === "ready",
  );
  const keys = overview.credentials.filter((item) => item === credential || item.status === "ok");
  const value = plan ? `plan:${plan.codingPlan}` : credential ? `key:${credential.id}` : "";

  function choose(next: string) {
    if (next === value) return;
    const nextPlan = plans.find(({ codingPlan }) => `plan:${codingPlan}` === next);
    if (nextPlan) return model.selectPlan(nextPlan.codingPlan);
    const key = keys.find(({ id }) => `key:${id}` === next);
    if (key) model.selectCredential(key);
  }

  return (
    <BotSettingsMenuRow
      title="Model"
      slot="bot-model-menu"
      value={name}
      problem={problem}
      fix={
        problem !== undefined && chosen ? (
          <ProviderFix
            className={BOT_SETTINGS_PILL_ACTION_CLASS}
            provider={chosen}
            signingIn={model.signingIn}
            onSignIn={() => plan && model.signIn(plan.codingPlan)}
            onReplace={() => credential && model.replaceCredential(credential)}
          />
        ) : undefined
      }
      disabled={model.updating}
    >
      <DropdownMenuRadioGroup value={value} onValueChange={choose}>
        {plans.map(({ codingPlan, displayName }) => (
          <DropdownMenuRadioItem key={codingPlan} value={`plan:${codingPlan}`}>
            <BotSettingsChoice name={displayName} note="Your plan" />
          </DropdownMenuRadioItem>
        ))}
        {keys.map((key) => (
          <DropdownMenuRadioItem key={key.id} value={`key:${key.id}`}>
            <BotSettingsChoice name={keyName(key, model.keyTarget(key))} note="API key" />
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      {plans.length + keys.length > 0 && <DropdownMenuSeparator />}
      <DropdownMenuItem onSelect={onOpenModels}>Another model…</DropdownMenuItem>
      <DropdownMenuItem data-slot="add-provider-row-button" onSelect={model.openAddProvider}>
        Add provider…
      </DropdownMenuItem>
    </BotSettingsMenuRow>
  );
}
