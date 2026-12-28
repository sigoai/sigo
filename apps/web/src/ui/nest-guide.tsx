import type * as React from "react";

/** Inline start of the guide line for nesting level `level` (1 = under the parent row's 18px mark). */
function guideInset(level: number): React.CSSProperties {
  // Level 1 runs under the parent's mark centre (8px padding + 9px); deeper levels under the 14px mark of the row above.
  const units = level === 1 ? 4.25 : 10.25 + 3.5 * (level - 2);
  return { insetInlineStart: `calc(var(--spacing) * ${units})` };
}

/**
 * For the nested row at `index` in a flat list of nesting depths (1 = direct child), whether the guide line of each
 * level 1..depth runs on past it: a level continues while a later row sits at that level before any shallower row.
 */
function nestGuideLevels(depths: readonly number[], index: number): boolean[] {
  const later = depths.slice(index + 1);
  return Array.from({ length: depths[index] ?? 0 }, (_, offset) => {
    const level = offset + 1;
    const next = later.find((depth) => depth <= level);
    return next === level;
  });
}

/**
 * Rounded-elbow guide for a nested sidebar row (decision 0149): worktrees under their Space and helpers under their
 * agent. The row must be `relative` with its mark at the nested inset. `continues[level - 1]` draws that level's line
 * through the row; the row's own level always turns into it with an elbow, so the last child ends the line there.
 * Lines reach 1px past the row so they bridge the 2px gap between rows.
 */
function NestGuide({ continues }: { continues: readonly boolean[] }) {
  const levels = continues.flatMap((runs, offset) => (runs ? [offset + 1] : []));
  return (
    <>
      {levels.map((level) => (
        <span
          key={level}
          aria-hidden="true"
          data-slot="nest-guide-line"
          style={guideInset(level)}
          className="pointer-events-none absolute -top-px -bottom-px border-s border-line"
        />
      ))}
      <span
        aria-hidden="true"
        data-slot="nest-guide-elbow"
        style={guideInset(continues.length)}
        className="pointer-events-none absolute -top-px h-3.75 w-3 rounded-es-inner border-s border-b border-line"
      />
    </>
  );
}

export { nestGuideLevels, NestGuide };
