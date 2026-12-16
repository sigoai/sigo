import { use, useDeferredValue } from "react";

import { SettingsGroup, SettingsRow } from "../ui/index.ts";
import { MobileExplainerContext, type MobileExplainerNavigation } from "./explainer-context.ts";
import { useExplainerAccount, useExplainerSearch } from "./explainer-data.ts";

interface SearchProps {
  query: string;
  onChoose: () => void;
  showAll?: boolean;
}

export function ExplainerSearchResults(props: SearchProps) {
  const context = use(MobileExplainerContext);
  return context ? <AccountExplainerSearchResults context={context} {...props} /> : null;
}

function AccountExplainerSearchResults({
  query,
  onChoose,
  showAll = true,
  context,
}: SearchProps & {
  context: MobileExplainerNavigation;
}) {
  const { accountId, enabled } = useExplainerAccount(context.service);
  const hits = useExplainerSearch(context.service, accountId, useDeferredValue(query), enabled);
  if (!enabled) return null;
  return (
    <SettingsGroup caption="Explainers">
      {hits.data?.map((hit) => (
        <SettingsRow
          key={JSON.stringify([hit.workspaceId, hit.id])}
          label={hit.title}
          sub={hit.matchedIn === "body" ? `${hit.before}${hit.match}${hit.after}` : undefined}
          chevron
          onPress={() => {
            onChoose();
            context.open({ id: hit.id, workspaceId: hit.workspaceId, match: hit.match });
          }}
        />
      ))}
      {showAll && (
        <SettingsRow
          label="All Explainers"
          chevron
          onPress={() => {
            onChoose();
            context.open();
          }}
        />
      )}
    </SettingsGroup>
  );
}
