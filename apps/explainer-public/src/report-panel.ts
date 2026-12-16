import { CAPSULE_RADIUS, WEB_RADIUS, webRem } from "@sigo/design-tokens";
import {
  PUBLIC_REPORT_DETAILS_LIMIT,
  publicReportReasons,
  type PublicReportResult,
} from "@sigo/explainers/contract";

export const reportPanelCss = `
  footer .report-trigger { margin-left: auto; padding-block: .25rem }
  .report-panel { position: absolute; inset: auto 1rem 3.5rem auto; width: min(22.5rem, calc(100% - 2rem)); max-height: calc(100dvh - 4rem); overflow: auto; box-sizing: border-box; padding: 1.125rem; border-radius: ${webRem(WEB_RADIUS.panel)}; background: var(--surface-popover); color: var(--fg-on-popover); box-shadow: var(--elevation-modal), 0 0 0 1px var(--line-overlay) }
  .report-panel h2 { margin: 0 0 .625rem; font-size: .9375rem; line-height: 1.375rem; font-weight: 600 }
  .report-panel p { margin: 0 0 .625rem; font-size: .875rem; color: var(--fg-muted) }
  .report-panel label { min-height: 2.25rem; display: flex; align-items: center; gap: .625rem; font-size: .875rem; cursor: pointer }
  .report-panel input { accent-color: var(--accent); margin: 0; width: 1rem; height: 1rem }
  .report-panel textarea { display: block; font: inherit; font-size: .8125rem; line-height: 1.25rem; margin: .5rem 0 .875rem; padding: .5rem .75rem; box-sizing: border-box; min-height: 4rem; width: 100%; border: 1px solid var(--line-input); color: inherit; background: transparent; border-radius: ${webRem(WEB_RADIUS.row)}; resize: vertical }
  .report-panel textarea::placeholder { color: var(--fg-subtle) }
  .report-actions { display: flex; justify-content: flex-end; gap: .5rem }
  .report-actions :is(a, button) { display: grid; place-items: center; box-sizing: border-box; min-height: 2rem; padding: 0 .875rem; border: 0; border-radius: ${CAPSULE_RADIUS}; background: var(--fill-regular); color: var(--fg); font: inherit; font-size: .8125rem; font-weight: 500; line-height: 1.25rem; text-decoration: none; cursor: pointer }
  .report-actions button { background: var(--accent); color: var(--fg-on-accent); font-weight: 600 }
  @media (max-width: 32.5rem) {
    footer .verify { order: 3 }
    .report-panel { inset: auto .5rem calc(5.25rem + max(0px, env(safe-area-inset-bottom) - 1.625rem)); width: auto; max-height: calc(100dvh - 6rem) }
    .report-panel label, .report-actions :is(a, button) { min-height: 2.75rem }
    .report-actions :is(a, button) { flex: 1 }
  }
`;

const errors: Record<Exclude<PublicReportResult, "accepted">, string> = {
  invalid: "Check your report and try again.",
  stale: "This page changed. Open the latest public version to report it.",
  limited: "Too many reports from this connection. Try again later.",
  unavailable: "Reports are temporarily unavailable. Try again later.",
};

export const reportStatuses: Record<PublicReportResult, number> = {
  accepted: 200,
  invalid: 400,
  stale: 409,
  limited: 429,
  unavailable: 503,
};

export function reportPanel(
  path: string,
  projection: string | undefined,
  result?: PublicReportResult,
): string {
  if (result === "accepted")
    return `<section class="report-panel" role="status"><h2>Thank you. We will look at it.</h2><p>If the page breaks the rules, Sigo turns the link off.</p><div class="report-actions"><a href="${path}">Close</a></div></section>`;

  const issue = result ? `<p role="alert">${errors[result]}</p>` : "";
  if (result === "stale" || !projection)
    return `<section class="report-panel" role="status">${issue}<div class="report-actions"><a href="${path}">Close</a></div></section>`;
  const reasons = Object.entries(publicReportReasons)
    .map(
      ([reason, label], index) =>
        `<label><input type="radio" name="reason" value="${reason}"${index === 0 ? " checked autofocus" : ""} required>${label}</label>`,
    )
    .join("");
  return `<section class="report-panel" role="dialog" aria-labelledby="report-heading"><h2 id="report-heading">What is wrong with this page?</h2>${issue}<form method="post" action="${path}"><input type="hidden" name="projection" value="${projection}"><div role="radiogroup" aria-labelledby="report-heading">${reasons}</div><textarea name="details" aria-label="Details, optional" placeholder="Details (optional)" maxlength="${PUBLIC_REPORT_DETAILS_LIMIT}"></textarea><div class="report-actions"><a href="${path}">Cancel</a><button type="submit">Send report</button></div></form></section>`;
}
