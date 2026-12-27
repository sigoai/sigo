import type { Person } from "./workspace-demo-content.ts";

// Demo Explainers for `pnpm dev:workspace --seed`. Pages are what an agent would publish: one self-contained HTML file.

const STYLE = `<style>
  :root { color-scheme: light dark; --line: #8884; --soft: #8882; --accent: #3b6fe0; }
  body { margin: 0; font: 16px/1.6 system-ui, sans-serif; }
  main { max-width: 720px; margin: 0 auto; padding: 48px 24px; }
  h1 { font-size: 30px; line-height: 1.2; } h2 { margin-top: 40px; font-size: 20px; }
  svg { width: 100%; height: auto; margin: 16px 0; }
  svg rect { fill: var(--soft); stroke: var(--line); } svg text { fill: currentColor; font-size: 13px; }
  svg path { fill: none; stroke: var(--accent); stroke-width: 2; }
  table { width: 100%; border-collapse: collapse; } td, th { padding: 8px; border-bottom: 1px solid var(--line); text-align: left; }
  code { padding: 2px 5px; border-radius: 4px; background: var(--soft); }
</style>`;

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>${STYLE}</head><body><main><h1>${title}</h1>${body}</main></body></html>`;
}

function flow(...steps: readonly string[]): string {
  const boxes = steps
    .map(
      (step, index) =>
        `<rect x="${index * 180 + 2}" y="20" width="140" height="48" rx="8"/><text x="${index * 180 + 72}" y="49" text-anchor="middle">${step}</text>${
          index ? `<path d="M${index * 180 - 36} 44h34"/>` : ""
        }`,
    )
    .join("");
  return `<svg viewBox="0 0 ${steps.length * 180 - 36} 88" role="img" aria-label="${steps.join(", then ")}">${boxes}</svg>`;
}

const HOLD = "The bank reserves the money first. We take it only when the merchant ships.";
const TIMEOUT = "If the bank does not answer within 10 minutes, the payment is canceled.";
const RETRY = "A failed delivery is sent again after 1, 5 and 30 minutes, then it stops.";

export interface DemoThread {
  /** The first paragraph of the page that has this exact text; `quote` is the part that is highlighted. */
  readonly paragraph: string;
  readonly quote: string;
  readonly messages: readonly (readonly [Person, string])[];
  readonly resolved?: true;
}

export interface DemoExplainer {
  readonly title: string;
  readonly author: Person;
  readonly project?: string;
  readonly shared: boolean;
  readonly agent: "claude-code" | "codex";
  readonly sourceNote: string;
  readonly sourceFiles: readonly string[];
  /** Published in order; the last one is the current version. */
  readonly versions: readonly string[];
  readonly threads?: readonly DemoThread[];
}

export const DEMO_EXPLAINERS: readonly DemoExplainer[] = [
  {
    title: "How a card payment works",
    author: "ada",
    project: "checkout",
    shared: true,
    agent: "claude-code",
    sourceNote: "Based on the payment state machine in payments-api. Disputes are not covered.",
    sourceFiles: ["src/payments/state.ts", "src/payments/capture.ts"],
    versions: [
      page(
        "How a card payment works",
        `<p>${HOLD}</p>${flow("Buyer pays", "Bank holds", "We capture")}`,
      ),
      page(
        "How a card payment works",
        `<p>${HOLD}</p>${flow("Buyer pays", "Bank checks", "Bank holds", "We capture")}
<h2>When the bank asks a question</h2><p>${TIMEOUT}</p>
<h2>States</h2><table><tr><th>State</th><th>Meaning</th></tr>
<tr><td><code>requires_action</code></td><td>The buyer has to confirm at the bank</td></tr>
<tr><td><code>authorized</code></td><td>The money is reserved</td></tr>
<tr><td><code>captured</code></td><td>The money is on its way to us</td></tr></table>`,
      ),
    ],
    threads: [
      {
        paragraph: HOLD,
        quote: "only when the merchant ships",
        messages: [
          ["sam", "Digital goods are captured at once. Should the page say so?"],
          ["ada", "Yes, I will ask for a short section about it."],
        ],
      },
      {
        paragraph: TIMEOUT,
        quote: "10 minutes",
        messages: [
          ["mei", "Is this ours or the bank's limit?"],
          ["ada", "Ours. It is set in state.ts."],
        ],
        resolved: true,
      },
    ],
  },
  {
    title: "Why webhooks stop after three retries",
    author: "sam",
    shared: true,
    agent: "codex",
    sourceNote: "Based on the delivery worker and its tests.",
    sourceFiles: ["src/webhooks/deliver.ts"],
    versions: [
      page(
        "Why webhooks stop after three retries",
        `<p>${RETRY}</p>${flow("Event", "Try", "Wait", "Give up")}<h2>What to change</h2><p>Keep trying for 24 hours and show the merchant what failed.</p>`,
      ),
    ],
    threads: [
      {
        paragraph: RETRY,
        quote: "then it stops",
        messages: [["jordan", "This surprised two of our merchants last week."]],
      },
    ],
  },
  {
    title: "What the risk score looks at",
    author: "mei",
    project: "fraud",
    shared: true,
    agent: "claude-code",
    sourceNote: "Based on the feature list in risk-engine.",
    sourceFiles: ["features/device.py", "features/velocity.py"],
    versions: [
      page(
        "What the risk score looks at",
        `<p>Each payment gets a score from 0 to 100. Above 80 it is declined.</p>
<table><tr><th>Signal</th><th>Weight</th></tr><tr><td>Failed cards on this device</td><td>35%</td></tr>
<tr><td>Country of card and buyer differ</td><td>25%</td></tr><tr><td>Order is far above the usual amount</td><td>25%</td></tr>
<tr><td>New email address</td><td>15%</td></tr></table>`,
      ),
    ],
  },
  {
    title: "Draft: moving balances to the new ledger",
    author: "ada",
    shared: false,
    agent: "claude-code",
    sourceNote: "A private draft: only its author can see it.",
    sourceFiles: ["migrations/0042_entries.sql"],
    versions: [
      page(
        "Draft: moving balances to the new ledger",
        `<p>Both ledgers run side by side for a month, and a nightly job compares them.</p>${flow("Copy", "Compare", "Switch")}`,
      ),
    ],
  },
];
