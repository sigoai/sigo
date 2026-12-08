import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const hash = (data) => `sha256:${createHash("sha256").update(data).digest("hex").slice(0, 16)}`;

export const isBoardName = (name) => /^[A-Za-z][A-Za-z0-9_-]*$/.test(name);

// Matches both English ("Source hash: `sha256:...`") and its legacy Chinese equivalent.
const SOURCE_HASH_RE = /(?:Source hash|源码哈希)[：:]\s*`(sha256:[0-9a-f]{16})`/i;

/**
 * Checks whether each board's exported spec matches its current `.dc.html` source and lists
 * the state screenshots to compare. Screenshots are build outputs of `pnpm design:render`
 * (not committed); preflight prints the render command, while device/platform availability
 * must be checked manually.
 */
export function designPreflight(root, boards) {
  const lines = [];
  for (const board of boards) {
    if (!isBoardName(board)) throw new Error(`Invalid board name: ${board}`);
    const specFile = join(root, "docs/design/export", `${board}.spec.md`);
    const sourceFile = join(root, "docs/design", `${board}.dc.html`);
    if (!existsSync(specFile) || !existsSync(sourceFile)) {
      lines.push(`${board}: missing spec or source file`);
      continue;
    }
    const spec = readFileSync(specFile, "utf8");
    const specHash = spec.match(SOURCE_HASH_RE)?.[1];
    const sourceHash = hash(readFileSync(sourceFile));
    const files = [...spec.matchAll(new RegExp(`\\x60${board}/([\\w.-]+\\.png)\\x60`, "g"))].map(
      (match) => match[1],
    );
    lines.push(
      `${board}: source ${sourceHash}; ${specHash === sourceHash ? "spec matches" : "spec mismatch; run pnpm design:generate first"}`,
    );
    lines.push(
      files.length > 0
        ? `  ${files.length} state screenshots: pnpm design:render ${board} (written to docs/design/export/${board}/)`
        : "  State list missing; inspect spec and manifest",
    );
  }
  lines.push(
    "Device & platform availability: unverified; verify during acceptance testing.",
    "Rendering board screenshots does not constitute visual sign-off.",
  );
  return `${lines.join("\n")}\n`;
}

/** Extracts preflight scope from board names mentioned in the ticket; otherwise left to the implementer. */
export function ticketPreflight(root, issue) {
  const design = join(root, "docs/design");
  const text = `${issue.title ?? ""}\n${issue.description ?? ""}`;
  const words = new Set(text.match(/[A-Za-z][A-Za-z0-9_-]*/g));
  const boards = existsSync(design)
    ? readdirSync(design)
        .filter((file) => file.endsWith(".dc.html"))
        .map((file) => file.slice(0, -".dc.html".length))
        .filter((board) => words.has(board))
    : [];
  const manual =
    /manual verification|visual comparison|side-by-side|physical device|Herdr App|人工验收|人工对照|肉眼|同刷新率|真机|并排对照/i.test(
      text,
    );
  const designReview =
    boards.length > 0 ||
    /design board|design spec|reference\s*PNG|画板|设计稿|参考\s*PNG/i.test(text);
  return { boards, plan: manual || designReview, designReview };
}
