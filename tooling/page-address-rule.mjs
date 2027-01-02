/**
 * Page addresses follow ADR-0136: the path says which page it is. The query forms that named a page before
 * have no redirect, so a link that is still written that way opens the wrong page without an error.
 */
const PAGES = "workspaces|explainers|sharedExplainer|bot|core";

const FORMER_ADDRESSES = [
  // `?workspaces=ws-1`, `&explainers=list`. The page of a Bot takes `?task=`, so only `&task=` counts here.
  new RegExp(`[?&](?:${PAGES}|space|connector|project|document)=`),
  /&task=/,
  // The start of a query on its own, as in `/task=PAY-1/` or `"document=" + slug` that a test expects in a URL.
  new RegExp(`["'\`/|(](?:${PAGES}|document|project|task)=(?!=)`),
  // `url.searchParams.set("workspaces", id)`, and `append_pair("workspaces", id)` in Rust.
  new RegExp(
    `(?:[pP]arams\\s*\\.\\s*(?:set|append|get|has)|append_pair)\\(\\s*"(?:${PAGES}|document|task)"`,
  ),
  // `new URLSearchParams({ workspaces: id })`.
  new RegExp(`URLSearchParams\\(\\s*\\{[^}]*\\b(?:${PAGES}|document|task)\\b`),
];

/** Files that hold a former address, or text like one, on purpose. */
export const FORMER_ADDRESS_FILES = new Map([
  ["apps/mobile/src/mobile-launch.test.ts", "the former address is refused"],
  ["apps/mobile/src/storage/preferences-storage.test.ts", "a retired preference is removed"],
  ["apps/mobile/src/terminal-link.test.ts", "the former address is refused"],
  [
    "apps/web/src/features/desktop-host/desktop-web-tab-pool-state.test.ts",
    "the former address is refused",
  ],
  ["crates/sigo-bots/src/turns/conversation_tools/search.rs", "the page of a Bot takes a Task"],
  ["crates/sigo-shell-client/src/deep_link.rs", "the former address is refused"],
  ["crates/sigo-web-surface-client/src/routes.rs", "the former address is refused"],
  ["crates/sigo-web-surface-client/src/state/tests.rs", "the former address is refused"],
  ["packages/commands/src/page-address.test.ts", "the former address is refused"],
  ["packages/golden-vectors/vectors/pages/addresses.json", "the former address is refused"],
  ["tooling/page-address-rule.mjs", "the rule"],
  ["tooling/tests/former-page-addresses.spec.ts", "the former address opens the home page"],
  ["tooling/tests/page-address-rule.test.mjs", "the test of the rule"],
  ["tooling/tests/web-home.spec.ts", "the former address opens the home page"],
]);

/** The lines of `source` that name a page with a query. A call may be split over lines. */
export function formerAddressLines(source) {
  const lines = new Set();
  for (const pattern of FORMER_ADDRESSES)
    for (const match of source.matchAll(new RegExp(pattern, "g")))
      lines.add(source.slice(0, match.index).split("\n").length);
  return [...lines].sort((a, b) => a - b);
}
