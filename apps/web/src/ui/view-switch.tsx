import { cn } from "./lib/utils.ts";
import { SlidingThumb, SlidingThumbGroup } from "./motion/index.ts";

/** The capsule in a title row that switches what the body below shows (PaneCard board; decisions 0055, 0115). */
export function ViewSwitch<View extends string>({
  views,
  view,
  onView,
}: {
  readonly views: readonly { readonly value: View; readonly label: string }[];
  readonly view: View;
  readonly onView: (view: View) => void;
}) {
  return (
    <SlidingThumbGroup>
      <div
        role="tablist"
        aria-label="View"
        data-slot="pane-view-switch"
        className="relative isolate flex flex-none rounded-capsule bg-fill-regular p-0.5"
      >
        {views.map(({ value, label }) => {
          const selected = value === view;
          return (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => onView(value)}
              className={cn(
                "relative h-5.5 cursor-pointer rounded-capsule border-0 bg-transparent px-2.5 text-caption leading-5.5 transition-colors focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none",
                selected ? "font-semibold text-fg" : "text-fg-muted hover:text-fg",
              )}
            >
              {selected && <SlidingThumb />}
              <span className="relative z-10">{label}</span>
            </button>
          );
        })}
      </div>
    </SlidingThumbGroup>
  );
}
