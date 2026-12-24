import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cwd } from "node:process";

import { test } from "vitest";

const VALID_SURFACES = new Set([
  "S1",
  "S1 + real-key/IME",
  "Real-key/IME",
  "S4",
  "S1 + S4",
  "Not ported",
]);

const VALID_STATUSES = new Set(["pending", "ported", "not-applicable"]);

const VALID_TICKETS = new Set([
  "SIGO-1046",
  "SIGO-1049",
  "SIGO-1050",
  "SIGO-1051",
  "SIGO-1052",
  "SIGO-1053",
  "SIGO-1054",
  "SIGO-1055",
  "SIGO-1056",
  "SIGO-1057",
  "SIGO-1058",
  "SIGO-1059",
  "SIGO-1060",
  "SIGO-1061",
  "SIGO-1062",
  "SIGO-1068",
  "SIGO-1069",
]);

const VALID_DU_TICKETS = new Set([
  "SIGO-1102",
  "SIGO-1103",
  "SIGO-1104",
  "SIGO-1105",
  "SIGO-1106",
  "SIGO-1107",
  "SIGO-1108",
  "SIGO-1109",
  "SIGO-1110",
  "SIGO-1111",
  "SIGO-1112",
  "SIGO-1113",
  "SIGO-1114",
  "SIGO-1115",
  "SIGO-1116",
  "SIGO-1117",
  "SIGO-1118",
  "SIGO-1119",
  "SIGO-1120",
  // Gaps found by the Electron code audit (section 7).
  "SIGO-1196",
  "SIGO-1202",
  "SIGO-1217",
]);

const EXPECTED_NT_IDS = Array.from(
  { length: 11 },
  (_, index) => `NT-${String(index + 1).padStart(2, "0")}`,
);
const EXPECTED_DF_IDS = Array.from(
  { length: 8 },
  (_, index) => `DF-${String(index + 1).padStart(2, "0")}`,
);

/** Discover all `@desktop`-tagged (Electron parity) Playwright spec paths relative to repo root, excluding `@desktop-native` NSH specs. */
export function discoverDesktopSpecs(root) {
  const testsDir = join(root, "tooling/tests");
  return readdirSync(testsDir)
    .filter((name) => name.endsWith(".spec.ts"))
    .sort()
    .filter((name) => /@desktop(?![A-Za-z0-9_-])/.test(readFileSync(join(testsDir, name), "utf8")))
    .map((name) => `tooling/tests/${name}`);
}

const INDEX_ROW_PATTERN =
  /^\|\s*(?:\[([^\]]+\.spec\.ts)\]\(\.\.\/tooling\/tests\/([^)]+\.spec\.ts)\)|`([^`]+\.spec\.ts)`)\s*\|\s*(\d+)\s*\|/;

const DP_ITEM_PATTERN =
  /^- \[([ x])\] \*\*(DP-\d{3})\*\* \| `(tooling\/tests\/[^`]+\.spec\.ts)` \((\d+)\/(\d+)\) \| `([^`]+)` \| `(SIGO-\d+)` \| `([^`]+)` -- (.+)$/;

const NT_ITEM_PATTERN =
  /^- \[([ x])\] \*\*(NT-\d{2})\*\* \| `([^`]+)` \| `(SIGO-\d+)` \| `([^`]+)` -- (.+)$/;

const DF_ITEM_PATTERN = /^- \[([ x])\] \*\*(DF-\d{2})\*\* \| `(SIGO-\d+)` \| `([^`]+)` -- (.+)$/;

const DU_ITEM_PATTERN =
  /^- \[([ x])\] \*\*(DU-\d{3})\*\* \| `([^`]+)` \| `(SIGO-\d+)` \| `([^`]+)` -- (.+)$/;

const TICKET_ROW_PATTERN =
  /^\|\s*`(SIGO-\d+)`\s*\|[^|]+\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|$/;

const SURFACE_ROW_PATTERN = /^\|\s*`([^`]+)`\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|$/;

function checkCheckboxAndStatus(id, checkbox, status, errors) {
  if (!VALID_STATUSES.has(status)) {
    errors.push(`${id}: unknown status "${status}"`);
    return;
  }
  const expectedBox = status === "pending" ? " " : "x";
  if (checkbox !== expectedBox) {
    errors.push(`${id}: checkbox "[${checkbox}]" disagrees with status "${status}"`);
  }
}

/** Validate checklist completeness, referential integrity, and summary consistency.
 * When `desktopSpecs` is omitted (post-cutover archived mode), validates the archived checklist
 * against its own Section 4 index and enforces zero `pending` items. */
export function validateParityChecklist(markdown, desktopSpecs = null) {
  const errors = [];
  const expectedSpecSet = desktopSpecs === null ? null : new Set(desktopSpecs);

  if ([...markdown].some((ch) => ch.charCodeAt(0) > 127)) {
    errors.push("checklist contains non-ASCII characters");
  }

  const indexSpecs = new Map();
  const dpItems = [];
  const ntItems = [];
  const dfItems = [];
  const duItems = [];
  const ticketSummaryRows = new Map();
  const surfaceSummaryRows = new Map();

  for (const rawLine of markdown.split("\n")) {
    const line = rawLine.trim();

    const indexMatch = INDEX_ROW_PATTERN.exec(line);
    if (indexMatch) {
      const [, labelName, targetName, archivedName, countText] = indexMatch;
      const specName = archivedName ?? targetName;
      const specPath = `tooling/tests/${specName}`;
      if (!archivedName && labelName !== targetName) {
        errors.push(`spec index link mismatch: label "${labelName}" vs target "${targetName}"`);
      }
      if (indexSpecs.has(specPath)) {
        errors.push(`duplicate spec index row: ${specPath}`);
      }
      indexSpecs.set(specPath, Number(countText));
      continue;
    }

    const dpMatch = DP_ITEM_PATTERN.exec(line);
    if (dpMatch) {
      const [, checkbox, id, specPath, indexText, totalText, surface, ticket, status, body] =
        dpMatch;
      dpItems.push({
        checkbox,
        id,
        specPath,
        caseIndex: Number(indexText),
        totalInFile: Number(totalText),
        surface,
        ticket,
        status,
        body,
      });
      continue;
    }

    const ntMatch = NT_ITEM_PATTERN.exec(line);
    if (ntMatch) {
      const [, checkbox, id, surface, ticket, status, body] = ntMatch;
      ntItems.push({ checkbox, id, surface, ticket, status, body });
      continue;
    }

    const dfMatch = DF_ITEM_PATTERN.exec(line);
    if (dfMatch) {
      const [, checkbox, id, ticket, status, body] = dfMatch;
      dfItems.push({ checkbox, id, ticket, status, body });
      continue;
    }

    const duMatch = DU_ITEM_PATTERN.exec(line);
    if (duMatch) {
      const [, checkbox, id, surface, ticket, status, body] = duMatch;
      duItems.push({ checkbox, id, surface, ticket, status, body });
      continue;
    }

    const ticketMatch = TICKET_ROW_PATTERN.exec(line);
    if (ticketMatch) {
      const [, ticket, dp, nt, df, total, pending, ported, na] = ticketMatch;
      ticketSummaryRows.set(ticket, {
        dp: Number(dp),
        nt: Number(nt),
        df: Number(df),
        total: Number(total),
        pending: Number(pending),
        ported: Number(ported),
        na: Number(na),
      });
      continue;
    }

    const surfaceMatch = SURFACE_ROW_PATTERN.exec(line);
    if (surfaceMatch && VALID_SURFACES.has(surfaceMatch[1])) {
      const [, surface, dp, nt, total] = surfaceMatch;
      surfaceSummaryRows.set(surface, {
        dp: Number(dp),
        nt: Number(nt),
        total: Number(total),
      });
    }
  }

  // 1. Validate Section 4 spec index (live mode checks against discovered specs; archived mode checks non-empty).
  if (expectedSpecSet !== null) {
    for (const spec of desktopSpecs) {
      if (!indexSpecs.has(spec)) {
        errors.push(`missing @desktop spec in Section 4 index: ${spec}`);
      }
    }
    for (const spec of indexSpecs.keys()) {
      if (!expectedSpecSet.has(spec)) {
        errors.push(`stale or non-@desktop spec in Section 4 index: ${spec}`);
      }
    }
  } else if (indexSpecs.size === 0) {
    errors.push("archived checklist must retain its Section 4 spec index");
  }

  // 2. Validate DP items (unique IDs, valid fields, full spec & case coverage).
  const seenDpIds = new Set();
  const dpBySpec = new Map();
  const validSpecSet = expectedSpecSet ?? new Set(indexSpecs.keys());
  for (const item of dpItems) {
    if (seenDpIds.has(item.id)) errors.push(`duplicate DP id: ${item.id}`);
    seenDpIds.add(item.id);

    if (!validSpecSet.has(item.specPath)) {
      errors.push(`${item.id}: references stale or non-@desktop spec ${item.specPath}`);
    }
    if (!VALID_SURFACES.has(item.surface)) {
      errors.push(`${item.id}: unknown surface "${item.surface}"`);
    }
    if (!VALID_TICKETS.has(item.ticket)) {
      errors.push(`${item.id}: unknown owning ticket "${item.ticket}"`);
    }
    checkCheckboxAndStatus(item.id, item.checkbox, item.status, errors);
    if (expectedSpecSet === null && item.status === "pending") {
      errors.push(`${item.id}: post-cutover archived checklist must have 0 pending items`);
    }

    if (item.surface === "Not ported" && item.status !== "not-applicable") {
      errors.push(`${item.id}: "Not ported" item must have status "not-applicable"`);
    }
    if (item.status === "not-applicable" && item.surface !== "Not ported") {
      errors.push(`${item.id}: "not-applicable" status requires surface "Not ported"`);
    }
    if (item.surface === "Not ported" && !/\bReason:\s+\S/.test(item.body)) {
      errors.push(`${item.id}: "Not ported" item must include an explicit "Reason:" justification`);
    }

    if (!dpBySpec.has(item.specPath)) dpBySpec.set(item.specPath, []);
    dpBySpec.get(item.specPath).push(item);
  }

  for (const spec of validSpecSet) {
    const items = dpBySpec.get(spec) ?? [];
    if (items.length === 0) {
      errors.push(`missing DP checklist items for @desktop spec: ${spec}`);
      continue;
    }
    const declaredCount = indexSpecs.get(spec);
    if (declaredCount !== undefined && declaredCount !== items.length) {
      errors.push(
        `${spec}: Section 4 declares ${declaredCount} test(s) but Section 5 has ${items.length} DP item(s)`,
      );
    }
    const indices = items.map((entry) => entry.caseIndex).sort((a, b) => a - b);
    const expectedIndices = Array.from({ length: items.length }, (_, i) => i + 1);
    if (
      indices.join(",") !== expectedIndices.join(",") ||
      items.some((entry) => entry.totalInFile !== items.length)
    ) {
      errors.push(
        `${spec}: DP case fractions must cover 1/${items.length}..${items.length}/${items.length}`,
      );
    }
  }

  // 3. Validate all 11 Native Terminal Checklist items (NT-01..NT-11).
  const seenNtIds = new Set();
  for (const item of ntItems) {
    if (seenNtIds.has(item.id)) errors.push(`duplicate NT id: ${item.id}`);
    seenNtIds.add(item.id);
    if (!VALID_SURFACES.has(item.surface) || item.surface === "Not ported") {
      errors.push(`${item.id}: invalid native terminal surface "${item.surface}"`);
    }
    if (!VALID_TICKETS.has(item.ticket)) {
      errors.push(`${item.id}: unknown owning ticket "${item.ticket}"`);
    }
    checkCheckboxAndStatus(item.id, item.checkbox, item.status, errors);
    if (!/\bVerification:\s+\S/.test(item.body)) {
      errors.push(`${item.id}: missing "Verification:" criteria`);
    }
  }
  for (const requiredId of EXPECTED_NT_IDS) {
    if (!seenNtIds.has(requiredId)) {
      errors.push(`missing Native Terminal Checklist item: ${requiredId}`);
    }
  }

  // 4. Validate all 8 desktop-fixture.ts capability mappings (DF-01..DF-08).
  const seenDfIds = new Set();
  for (const item of dfItems) {
    if (seenDfIds.has(item.id)) errors.push(`duplicate DF id: ${item.id}`);
    seenDfIds.add(item.id);
    if (!VALID_TICKETS.has(item.ticket)) {
      errors.push(`${item.id}: unknown owning ticket "${item.ticket}"`);
    }
    checkCheckboxAndStatus(item.id, item.checkbox, item.status, errors);
    if (!/\bNSH seam:\s+\S/.test(item.body)) {
      errors.push(`${item.id}: missing "NSH seam:" mapping`);
    }
  }
  for (const requiredId of EXPECTED_DF_IDS) {
    if (!seenDfIds.has(requiredId)) {
      errors.push(`missing desktop-fixture capability mapping: ${requiredId}`);
    }
  }

  // 4b. Validate UI-level parity items (DU-NNN, SIGO-1101) when present.
  const seenDuIds = new Set();
  for (const item of duItems) {
    if (seenDuIds.has(item.id)) errors.push(`duplicate DU id: ${item.id}`);
    seenDuIds.add(item.id);
    if (!VALID_SURFACES.has(item.surface)) {
      errors.push(`${item.id}: unknown surface "${item.surface}"`);
    }
    if (!VALID_DU_TICKETS.has(item.ticket)) {
      errors.push(`${item.id}: unknown SIGO-1101 owning ticket "${item.ticket}"`);
    }
    checkCheckboxAndStatus(item.id, item.checkbox, item.status, errors);
    if (item.status === "not-applicable" && !/\bReason:\s+\S/.test(item.body)) {
      errors.push(
        `${item.id}: "not-applicable" item must include an explicit "Reason:" justification`,
      );
    }
  }

  // 5. Validate Section 1 summary tables match actual parsed items.
  if (ticketSummaryRows.size > 0) {
    const computed = new Map();
    for (const ticket of VALID_TICKETS) {
      computed.set(ticket, { dp: 0, nt: 0, df: 0, total: 0, pending: 0, ported: 0, na: 0 });
    }
    const tally = (kind, item) => {
      const row = computed.get(item.ticket);
      if (!row) return;
      row[kind] += 1;
      row.total += 1;
      if (item.status === "pending") row.pending += 1;
      else if (item.status === "ported") row.ported += 1;
      else if (item.status === "not-applicable") row.na += 1;
    };
    for (const item of dpItems) tally("dp", item);
    for (const item of ntItems) tally("nt", item);
    for (const item of dfItems) tally("df", item);

    for (const [ticket, actual] of computed) {
      const declared = ticketSummaryRows.get(ticket);
      if (!declared) {
        errors.push(`Section 1 ticket table missing row for ${ticket}`);
        continue;
      }
      if (JSON.stringify(declared) !== JSON.stringify(actual)) {
        errors.push(
          `Section 1 ticket table count mismatch for ${ticket}: declared ${JSON.stringify(declared)} vs actual ${JSON.stringify(actual)}`,
        );
      }
    }
  }

  if (surfaceSummaryRows.size > 0) {
    const computedSurface = new Map();
    for (const surface of VALID_SURFACES) {
      computedSurface.set(surface, { dp: 0, nt: 0, total: 0 });
    }
    for (const item of dpItems) {
      const row = computedSurface.get(item.surface);
      if (row) {
        row.dp += 1;
        row.total += 1;
      }
    }
    for (const item of ntItems) {
      const row = computedSurface.get(item.surface);
      if (row) {
        row.nt += 1;
        row.total += 1;
      }
    }
    for (const [surface, actual] of computedSurface) {
      const declared = surfaceSummaryRows.get(surface);
      if (!declared) {
        errors.push(`Section 1 surface table missing row for "${surface}"`);
        continue;
      }
      if (JSON.stringify(declared) !== JSON.stringify(actual)) {
        errors.push(
          `Section 1 surface table count mismatch for "${surface}": declared ${JSON.stringify(declared)} vs actual ${JSON.stringify(actual)}`,
        );
      }
    }
  }

  return {
    errors,
    counts: {
      specs: indexSpecs.size,
      dp: dpItems.length,
      nt: ntItems.length,
      df: dfItems.length,
      du: duItems.length,
    },
  };
}

test("Post-cutover archived Desktop NSH parity checklist is 100% complete with zero legacy @desktop specs remaining", () => {
  const root = cwd();
  const checklistPath = join(root, "docs/desktop-nsh-parity.md");
  assert.equal(existsSync(checklistPath), true, "missing docs/desktop-nsh-parity.md");

  const markdown = readFileSync(checklistPath, "utf8");
  const legacySpecs = discoverDesktopSpecs(root);
  assert.deepEqual(legacySpecs, [], "post-cutover repo must have 0 legacy @desktop specs");

  const { errors, counts } = validateParityChecklist(markdown, null);
  assert.deepEqual(errors, []);
  assert.equal(counts.nt, 11);
  assert.equal(counts.df, 8);
  assert.equal(counts.dp + counts.nt + counts.df, 188);
  assert.ok(counts.du >= 16, `expected at least 16 DU- UI-level parity items, got ${counts.du}`);
});

test("parity checklist validator flags missing specs, stale paths, unjustified Not ported items, and checkbox mismatches", () => {
  const broken = [
    "| [stale.spec.ts](../tooling/tests/stale.spec.ts) | 1 | `DP-001` | `S1` | `SIGO-1049` | `pending` |",
    "- [x] **DP-001** | `tooling/tests/stale.spec.ts` (1/1) | `Not ported` | `SIGO-1049` | `not-applicable` -- Missing reason text.",
    "- [x] **DP-002** | `tooling/tests/real.spec.ts` (1/1) | `S1` | `SIGO-9999` | `pending` -- Bad ticket and checkbox.",
    "- [ ] **NT-01** | `S1` | `SIGO-1068` | `pending` -- Missing verification prefix.",
    "- [ ] **DF-01** | `SIGO-1046` | `pending` -- Missing seam prefix.",
  ].join("\n");

  const { errors } = validateParityChecklist(broken, [
    "tooling/tests/real.spec.ts",
    "tooling/tests/omitted.spec.ts",
  ]);

  assert.ok(
    errors.some((msg) =>
      msg.includes("missing @desktop spec in Section 4 index: tooling/tests/omitted.spec.ts"),
    ),
  );
  assert.ok(
    errors.some((msg) =>
      msg.includes("stale or non-@desktop spec in Section 4 index: tooling/tests/stale.spec.ts"),
    ),
  );
  assert.ok(
    errors.some((msg) =>
      msg.includes('DP-001: "Not ported" item must include an explicit "Reason:"'),
    ),
  );
  assert.ok(errors.some((msg) => msg.includes('DP-002: unknown owning ticket "SIGO-9999"')));
  assert.ok(
    errors.some((msg) => msg.includes('DP-002: checkbox "[x]" disagrees with status "pending"')),
  );
  assert.ok(errors.some((msg) => msg.includes('NT-01: missing "Verification:" criteria')));
  assert.ok(errors.some((msg) => msg.includes("missing Native Terminal Checklist item: NT-11")));
  assert.ok(errors.some((msg) => msg.includes('DF-01: missing "NSH seam:" mapping')));
  assert.ok(
    errors.some((msg) => msg.includes("missing desktop-fixture capability mapping: DF-08")),
  );
});
