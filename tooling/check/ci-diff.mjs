// Only Markdown counts as documentation, and only outside the folders pnpm check reads: design boards (docs/design)
// feed design:check, docs/design-system holds generated token outputs, and component *.spec.md files live under apps.
// Documentation-only changes still run the Markdown link and tracker checks (tooling/tests/docs.test.mjs).
const DOCS = /^(?:docs\/(?!design\/|design-system\/).*|\.agents\/.*|[^/]*)\.md$/;

/** True only when there is at least one changed file and every one of them is documentation. */
export function isDocsOnly(files) {
  return files.length > 0 && files.every((file) => DOCS.test(file));
}

/** The tested PR merge commit's first parent is its target base. */
export function ciBaseRef(event, before, candidate = "HEAD") {
  if (event === "pull_request") return `${candidate}^1`;
  if (event === "push" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(before) && !/^0+$/.test(before)) {
    return before;
  }
  return null;
}
