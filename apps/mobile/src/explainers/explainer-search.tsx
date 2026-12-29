import { use, useDeferredValue, type ReactNode } from "react";

import type { SearchItem } from "../search/search-items.ts";
import { SettingsGroup, SettingsRow } from "../ui/index.ts";
import { MobileExplainerContext, type MobileExplainerNavigation } from "./explainer-context.ts";
import { useExplainerAccount, useExplainerSearch } from "./explainer-data.ts";

type ExplainerItem = SearchItem & { readonly sub?: string | undefined };

/** The Explainers of the account that have the query in them, and the page of all of them as the first. */
function useExplainerItems(
  context: MobileExplainerNavigation,
  query: string,
): readonly ExplainerItem[] {
  const { accountId, enabled } = useExplainerAccount(context.service);
  const asked = useDeferredValue(query);
  const hits = useExplainerSearch(context.service, accountId, asked, enabled && asked !== "");
  if (!enabled) return [];
  const mark = { kind: "explainer" } as const;
  return [
    {
      mark,
      off: false,
      key: "explainers",
      name: "Explainers",
      where: "",
      open: () => context.open(),
    },
    ...(query === "" ? [] : (hits.data ?? [])).map(
      ({ id, workspaceId, title, matchedIn, before, match, after }): ExplainerItem => ({
        mark,
        off: false,
        key: `explainer:${JSON.stringify([workspaceId, id])}`,
        name: title,
        where: "Explainer",
        sub: matchedIn === "body" ? `${before}${match}${after}` : undefined,
        open: () => context.open({ id, workspaceId, match }),
      }),
    ),
  ];
}

interface ExplainerItemsProps {
  readonly query: string;
  readonly children: (items: readonly ExplainerItem[]) => ReactNode;
}

/** For Search: `children` draws them among the other things that it found. */
export function ExplainerItems(props: ExplainerItemsProps) {
  const context = use(MobileExplainerContext);
  return context ? <AccountExplainerItems context={context} {...props} /> : props.children([]);
}

function AccountExplainerItems({
  context,
  query,
  children,
}: ExplainerItemsProps & { readonly context: MobileExplainerNavigation }) {
  return children(useExplainerItems(context, query));
}

/** For the page of the Explainers. */
export function ExplainerSearchResults({
  query,
  onChoose,
}: {
  readonly query: string;
  readonly onChoose: () => void;
}) {
  return (
    <ExplainerItems query={query}>
      {([all, ...items]) =>
        all && (
          <SettingsGroup caption="Explainers">
            {items.map(({ key, name, sub, open }) => (
              <SettingsRow
                key={key}
                label={name}
                sub={sub}
                chevron
                onPress={() => {
                  onChoose();
                  open();
                }}
              />
            ))}
          </SettingsGroup>
        )
      }
    </ExplainerItems>
  );
}
