import type { TaskRow } from "../contract/tasks.ts";

export interface TaskSearchMatch {
  readonly field: "identifier" | "title" | "description";
  readonly snippet: string;
  readonly matchStart: number;
  readonly matchEnd: number;
}

const SNIPPET_CONTEXT_BEFORE = 28;
const SNIPPET_CONTEXT_AFTER = 64;

function buildSnippet(
  source: string,
  index: number,
  queryLength: number,
): { readonly snippet: string; readonly matchStart: number; readonly matchEnd: number } {
  const start = Math.max(0, index - SNIPPET_CONTEXT_BEFORE);
  const end = Math.min(source.length, index + queryLength + SNIPPET_CONTEXT_AFTER);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < source.length ? "..." : "";
  const slice = source.slice(start, end).replace(/\s+/g, " ");
  const rawMatchOffset = index - start;
  const snippet = `${prefix}${slice}${suffix}`;
  const matchStart = Math.min(prefix.length + rawMatchOffset, snippet.length);
  const matchEnd = Math.min(matchStart + queryLength, snippet.length);
  return { snippet, matchStart, matchEnd };
}

/** Where a Task matches the search text, in the order identifier, title, description, separate words. */
export function matchTaskSearch(
  task: TaskRow,
  normalizedQuery: string,
  tokens: readonly string[],
): TaskSearchMatch | null {
  const queryLen = normalizedQuery.length;

  // 1. Identifier or numeric match (`PAY-41` or `41`).
  const idLower =
    task.identifier !== null
      ? task.identifier.toLowerCase()
      : task.number !== null
        ? String(task.number)
        : "";
  if (idLower.length > 0) {
    const idIdx = idLower.indexOf(normalizedQuery);
    if (idIdx >= 0) {
      return {
        field: "identifier",
        snippet: task.identifier ?? idLower,
        matchStart: idIdx,
        matchEnd: idIdx + queryLen,
      };
    }
  }

  // 2. Title exact-phrase match.
  const titleLower = task.title.toLowerCase();
  const titleIdx = titleLower.indexOf(normalizedQuery);
  if (titleIdx >= 0) {
    return {
      field: "title",
      snippet: task.title,
      matchStart: titleIdx,
      matchEnd: titleIdx + queryLen,
    };
  }

  // 3. Description exact-phrase match.
  const descLower =
    task.descriptionMarkdown.length > 0 ? task.descriptionMarkdown.toLowerCase() : "";
  if (descLower.length > 0) {
    const descIdx = descLower.indexOf(normalizedQuery);
    if (descIdx >= 0) {
      const { snippet, matchStart, matchEnd } = buildSnippet(
        task.descriptionMarkdown,
        descIdx,
        queryLen,
      );
      return {
        field: "description",
        snippet,
        matchStart,
        matchEnd,
      };
    }
  }

  // 4. Multi-word token match (every whitespace-separated token must appear across identifier, title, or description).
  if (tokens.length <= 1) return null;

  let firstTitleIdx = -1;
  let firstTitleLen = 0;
  let firstDescIdx = -1;
  let firstDescLen = 0;
  let allInTitleOrId = true;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;
    const inId = idLower.length > 0 && idLower.includes(token);
    const tIdx = titleLower.indexOf(token);
    const inTitle = tIdx >= 0;
    const dIdx = descLower.length > 0 ? descLower.indexOf(token) : -1;
    const inDesc = dIdx >= 0;
    if (!inId && !inTitle && !inDesc) return null;
    if (inTitle && (firstTitleIdx < 0 || tIdx < firstTitleIdx)) {
      firstTitleIdx = tIdx;
      firstTitleLen = token.length;
    }
    if (!inId && !inTitle) {
      allInTitleOrId = false;
    }
    if (inDesc && (firstDescIdx < 0 || dIdx < firstDescIdx)) {
      firstDescIdx = dIdx;
      firstDescLen = token.length;
    }
  }

  if (allInTitleOrId && firstTitleIdx >= 0) {
    return {
      field: "title",
      snippet: task.title,
      matchStart: firstTitleIdx,
      matchEnd: firstTitleIdx + firstTitleLen,
    };
  }
  if (firstDescIdx >= 0) {
    const { snippet, matchStart, matchEnd } = buildSnippet(
      task.descriptionMarkdown,
      firstDescIdx,
      firstDescLen,
    );
    return {
      field: "description",
      snippet,
      matchStart,
      matchEnd,
    };
  }
  return {
    field: "identifier",
    snippet: task.identifier ?? idLower,
    matchStart: 0,
    matchEnd: 0,
  };
}
