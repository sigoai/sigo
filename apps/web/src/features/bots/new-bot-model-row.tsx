import type { ModelSlotTarget } from "@sigo/model-access/contract";
import {
  chooseModel,
  chosenModel,
  newBotModelGroups,
  thinkingLevels,
  withEffort,
  type ModelGroup,
  type ModelOverview,
} from "@sigo/model-access/headless";

import {
  AgentMark,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "../../ui/index.ts";
import { ProviderMarkTile } from "./add-provider/index.ts";
import { BotSettingsChoice } from "./bot-settings-section.tsx";
import { NewBotRow } from "./new-bot-row.tsx";
import { useDiscoveryRefreshOnMount } from "./use-discovery-refresh.ts";

/**
 * `Model` and `Thinking` of New Bot (DeskBotNew `state=models|thinking|chosen|key|noModel`, decision 0245): both already
 * answered with what is ready on the computer. One press on a model also says whose it is. Showing the rows looks again,
 * so they know of agents installed or signed in since.
 */
export function NewBotModelRows({
  environmentId,
  overview,
  brain,
  onChange,
}: {
  readonly environmentId: string;
  readonly overview: ModelOverview | undefined;
  readonly brain: ModelSlotTarget | undefined;
  readonly onChange: (brain: ModelSlotTarget) => void;
}) {
  useDiscoveryRefreshOnMount(environmentId);
  const groups = newBotModelGroups(overview, brain);
  const chosen = chosenModel(groups);
  const thinking = thinkingLevels(overview, brain);
  return (
    <>
      <NewBotRow
        title="Model"
        slot="new-bot-model"
        value={chosen?.label}
        mark={chosen && <GroupMark group={chosen.group} />}
        disabled={groups.length === 0}
      >
        <DropdownMenuRadioGroup
          value={chosen?.entry.value ?? ""}
          onValueChange={(value) => {
            const entry = groups
              .flatMap(({ entries }) => entries)
              .find((item) => item.value === value);
            if (entry) onChange(chooseModel(overview, brain, entry));
          }}
        >
          {groups.map(({ id, name, note, ready, entries }) => {
            const items = entries.map((entry) => (
              <DropdownMenuRadioItem key={entry.value} value={entry.value}>
                <BotSettingsChoice name={entry.name} note={ready ? entry.note : note} />
              </DropdownMenuRadioItem>
            ));
            if (!ready) return items;
            return (
              <DropdownMenuGroup key={id} aria-label={`${name}, ${note}`}>
                <DropdownMenuLabel className="flex">
                  <BotSettingsChoice name={name} note={note} />
                </DropdownMenuLabel>
                {items}
              </DropdownMenuGroup>
            );
          })}
        </DropdownMenuRadioGroup>
      </NewBotRow>
      {brain && thinking && (
        <NewBotRow title="Thinking" slot="new-bot-thinking" value={thinking.valueName}>
          <DropdownMenuRadioGroup
            value={thinking.value}
            onValueChange={(effort) => onChange(withEffort(brain, effort))}
          >
            {thinking.choices.map(({ value, name, description }) => (
              <DropdownMenuRadioItem key={value} value={value}>
                <BotSettingsChoice name={name} note={description || undefined} />
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </NewBotRow>
      )}
    </>
  );
}

function GroupMark({ group: { plan, credential } }: { readonly group: ModelGroup }) {
  return plan ? (
    <AgentMark agent={plan.codingPlan} aria-hidden="true" />
  ) : (
    <ProviderMarkTile
      markId={credential.provider}
      label=""
      size="sm"
      decorative
      className="size-4"
    />
  );
}
