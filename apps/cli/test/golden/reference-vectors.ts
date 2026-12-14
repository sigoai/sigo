import { parseReference, referenceKinds, type ResourceKind } from "../../src/reference-grammar.ts";
import {
  type ReferenceComputer,
  type ReferenceContext,
  type ReferenceLocation,
  referenceSelector,
  resolveReference,
} from "../../src/reference.ts";

// Generator for `terminal-reference/references.json`: the ADR-0063 reference grammar
// `computer[:target]/space/tab.pane`, selector formatting, and resolution against a catalog.

export const REFERENCE_VECTORS = "terminal-reference/references.json";

/** Drop keys whose value is undefined so the JSON form only lists present parts. */
export const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value ?? null));

export const SELECTORS: string[] = [
  "",
  "mac",
  "mac:",
  ":dev",
  "mac:dev",
  "mac:dev:extra",
  "mac/",
  "/sigo",
  "mac/sigo",
  "mac:dev/sigo",
  "mac//",
  "mac/sigo/main",
  "mac/sigo/main.shell",
  "mac/sigo/.shell",
  "mac/sigo/main.",
  "mac:dev/sigo/main.shell",
  "mac/sigo/main.shell.extra",
  "sigo/main.shell",
  "mac:dev/main.shell",
  "main.shell",
  "shell",
  "a/b/c/d",
  "My%20Mac",
  "mac%3Adev",
  "mac/my%2Fspace",
  "mac/sigo/v1%2E2.shell",
  "caf%C3%A9",
  "%E0%A4%A",
  "%20",
  "%20%20/sigo",
  "a%00b",
  "a\u0001b",
  "mac/sigo/t%C3%A4b.p%2E1",
];

export const LOCATIONS: ReferenceLocation[] = [
  { computerId: "c-mac" },
  { computerId: "c-mac", targetId: "dev" },
  { computerId: "c-mac", spaceId: "sp1" },
  { computerId: "c-mac", targetId: "dev", spaceId: "sp3", tabId: "tb4", paneId: "p5" },
  { computerId: "c-mac", spaceId: "sp1", tabId: "tb1" },
  { computerId: "a:b/c%d", targetId: "t:1/2", spaceId: "s/p%", tabId: "t.a/b", paneId: "p.a/b" },
  { computerId: "c", spaceId: "s.1", tabId: "t.1" },
  {
    computerId: "café",
    spaceId: "space with spaces",
    tabId: "tab\u0007bell",
    paneId: "pane\u009b",
  },
];

export const CATALOG: ReferenceComputer[] = [
  {
    id: "c-mac",
    name: "Mac",
    targets: [
      {
        id: "default",
        default: true,
        socketPath: "/run/sigo/core.sock",
        spaces: [
          {
            id: "sp1",
            name: "sigo",
            checkoutDirectory: "/home/u/sigo",
            tabs: [
              {
                id: "tb1",
                name: "main",
                panes: [
                  { id: "p1", name: "shell", terminalAddress: "t1" },
                  { id: "p2", name: "agent", terminalAddress: "t2" },
                ],
              },
              { id: "tb2", name: "docs", panes: [{ id: "p3", terminalAddress: "t3" }] },
            ],
          },
          {
            id: "sp2",
            name: "Sigo Web",
            tabs: [
              {
                id: "tb3",
                name: "main",
                panes: [{ id: "p4", name: "shell", terminalAddress: "t4" }],
              },
            ],
          },
        ],
      },
      {
        id: "dev",
        name: "devbox",
        spaces: [
          {
            id: "sp3",
            name: "sigo",
            tabs: [
              {
                id: "tb4",
                name: "main",
                panes: [{ id: "p5", name: "shell", terminalAddress: "t5" }],
              },
            ],
          },
        ],
      },
    ],
  },
  {
    id: "c-linux",
    name: "Linux box",
    targets: [
      {
        id: "default",
        spaces: [
          {
            id: "sp9",
            name: "infra",
            tabs: [{ id: "tb9", panes: [{ id: "p9", terminalAddress: "t9" }] }],
          },
        ],
      },
    ],
  },
  { id: "c-mac-mini", name: "Mac mini", targets: [{ id: "default", spaces: [] }] },
];

const inPane: ReferenceContext = {
  pane: { socketPath: "/run/sigo/core.sock", terminalAddress: "t2" },
};
const inCheckout: ReferenceContext = { checkoutDirectory: "/home/u/sigo" };

export const RESOLUTIONS: {
  name: string;
  kind: ResourceKind;
  selector: string;
  context?: ReferenceContext;
}[] = [
  { name: "computer-by-id", kind: "computer", selector: "c-mac" },
  { name: "computer-name-beats-prefix", kind: "computer", selector: "mac" },
  { name: "computer-unique-prefix", kind: "computer", selector: "c-mac-" },
  { name: "computer-prefix-ambiguous", kind: "computer", selector: "c-m" },
  { name: "computer-unmatched", kind: "computer", selector: "zzz" },
  { name: "computer-missing", kind: "computer", selector: "" },
  { name: "computer-percent-encoded-name", kind: "computer", selector: "Mac%20mini" },
  { name: "target-by-name", kind: "target", selector: "mac:devbox" },
  { name: "target-without-computer", kind: "target", selector: "mac" },
  { name: "target-missing", kind: "target", selector: "mac:" },
  { name: "space-default-target", kind: "space", selector: "mac/sigo" },
  { name: "space-named-target", kind: "space", selector: "mac:dev/sigo" },
  { name: "space-ambiguous-across-targets", kind: "space", selector: "sigo" },
  { name: "space-case-insensitive-name", kind: "space", selector: "mac/SIGO WEB" },
  { name: "space-from-checkout", kind: "space", selector: "", context: inCheckout },
  { name: "space-unmatched", kind: "space", selector: "mac" },
  { name: "space-missing", kind: "space", selector: "mac:" },
  { name: "tab-by-name", kind: "tab", selector: "mac/sigo/main" },
  { name: "tab-by-prefix", kind: "tab", selector: "mac/sigo/d" },
  { name: "tab-unmatched-space", kind: "tab", selector: "mac/sigo" },
  { name: "tab-missing", kind: "tab", selector: "mac:" },
  { name: "pane-full", kind: "pane", selector: "mac/sigo/main.shell" },
  { name: "pane-without-tab", kind: "pane", selector: "mac/sigo/agent" },
  { name: "pane-by-terminal-address", kind: "pane", selector: "mac/sigo/t3" },
  { name: "pane-ambiguous", kind: "pane", selector: "shell" },
  { name: "pane-unmatched", kind: "pane", selector: "mac/sigo/main.nope" },
  { name: "pane-from-context", kind: "pane", selector: "", context: inPane },
  { name: "pane-name-inside-context-space", kind: "pane", selector: "shell", context: inPane },
  { name: "pane-invalid", kind: "pane", selector: "a/b/c/d" },
];

export function referenceVectors() {
  return {
    description:
      "Terminal references (apps/cli/src/reference-grammar.ts, reference.ts; ADR-0063): `computer[:target]/space/tab.pane`. `parse` lists each selector's parts per expected kind (null when invalid); parts are percent-decoded and absent parts are omitted. `format` turns a location into a selector. `resolve` resolves selectors against `catalog`.",
    parse: SELECTORS.map((selector) => ({
      selector,
      results: Object.fromEntries(
        referenceKinds.map((kind) => [kind, plain(parseReference(selector, kind))]),
      ),
    })),
    format: LOCATIONS.map((location) => ({ location, selector: referenceSelector(location) })),
    catalog: CATALOG,
    resolve: RESOLUTIONS.map(({ name, kind, selector, context }) => {
      const request = { catalog: CATALOG, kind, selector };
      const result = plain(resolveReference(context ? { ...request, context } : request));
      return context ? { name, kind, selector, context, result } : { name, kind, selector, result };
    }),
  };
}
