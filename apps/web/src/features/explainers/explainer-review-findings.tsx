import type { PublicReviewFinding } from "@sigo/explainers/contract";
import { Check } from "lucide-react";
import { useState } from "react";

import { Button, toast } from "../../ui/index.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";

const labels: Record<PublicReviewFinding["kind"], string> = {
  "api-key": "API key",
  "private-key": "Private key",
  "access-token": "Access token",
  email: "Email address",
  "internal-host": "Internal host name",
  "local-path": "Local path",
  "person-name": "Personal name",
  "hidden-text": "Hidden text",
};

const locations: Record<PublicReviewFinding["location"], string> = {
  page: "In the page",
  title: "In the title",
  byline: "In the byline",
  source: "In the authored source",
};

export function ExplainerReviewFindings({
  id,
  version,
  findings,
  show,
}: {
  id: string;
  version: number;
  findings: PublicReviewFinding[];
  show: (id: number) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const desktop = useDesktopBridge();

  function startDraft(finding: PublicReviewFinding) {
    const selected = finding.blocking ? findings.filter(({ blocking }) => blocking) : [finding];
    const references = selected.map(
      ({ id, kind, location }) => `- Finding ${id}: ${labels[kind]} (${locations[location]})`,
    );
    const subject = finding.blocking ? "credentials" : "the flagged information";
    const instruction = finding.blocking
      ? "Inspect the original source locally. Do not repeat the credential values."
      : "Inspect the original source locally. Do not repeat the flagged value.";
    setDraft(
      [
        `Remove ${subject} from Explainer ${id}, version ${version}, and publish a new private version for review.`,
        instruction,
        ...references,
      ].join("\n"),
    );
  }

  async function copy(text: string) {
    try {
      await (desktop?.clipboard ?? navigator.clipboard).writeText(text);
      toast.success("Prompt copied");
    } catch {
      toast.error("Could not copy the prompt");
    }
  }

  if (!findings.length) {
    return (
      <div className="flex gap-2 border-t border-line py-3 text-body-sm">
        <Check className="mt-0.5 size-4 shrink-0 text-status-done" aria-hidden="true" />
        <div>
          <div>No secrets found by automatic check</div>
          <div className="text-fg-muted">
            It cannot tell whether something is a business secret.
          </div>
        </div>
      </div>
    );
  }
  const firstBlock = findings.find(({ blocking }) => blocking);
  return (
    <div className="grid min-h-0 gap-2 border-t border-line pt-3">
      <ul
        aria-label="Publication findings"
        className="m-0 grid max-h-60 list-none gap-3 overflow-auto p-0"
      >
        {findings.map((finding) => (
          <li key={finding.id} className="flex items-start gap-2">
            <span
              className={`grid size-5 shrink-0 place-content-center rounded-capsule text-caption ${finding.blocking ? "bg-danger text-fg-on-danger" : "bg-fill-regular text-fg"}`}
            >
              {finding.id}
            </span>
            <div className="grid min-w-0 gap-1">
              <div className="font-medium">{labels[finding.kind]}</div>
              <p className="m-0 text-body-sm text-fg-muted">
                {locations[finding.location]}.{" "}
                {finding.blocking ? "Remove it to continue." : "Keep it if readers may know it."}
              </p>
              {(finding.blocking || finding.display) && (
                <code className="w-fit max-w-full rounded-inner bg-fill-faint px-1 text-body-sm wrap-anywhere">
                  {finding.display ?? "[redacted]"}
                </code>
              )}
              <div className="flex flex-wrap gap-2">
                {(!finding.blocking || finding === firstBlock) && (
                  <Button
                    type="button"
                    size="small"
                    variant={finding.blocking ? "accent" : "secondary"}
                    onClick={() => startDraft(finding)}
                  >
                    Ask agent to remove
                  </Button>
                )}
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  aria-label={`Show on page, finding ${finding.id}`}
                  onClick={() => show(finding.id)}
                >
                  Show on page
                </Button>
              </div>
            </div>
          </li>
        ))}
      </ul>
      {draft !== undefined && (
        <div className="grid gap-2 rounded-inner bg-fill-faint p-3">
          <label htmlFor="explainer-removal-prompt" className="font-medium">
            Draft for your agent
          </label>
          <textarea
            id="explainer-removal-prompt"
            className="min-h-24 w-full resize-y rounded-inner border border-line bg-surface-card p-2 text-body-sm"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="small" variant="secondary" onClick={() => void copy(draft)}>
              Copy prompt
            </Button>
            <Button type="button" size="small" variant="ghost" onClick={() => setDraft(undefined)}>
              Close draft
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
