import { emptyArtDots, type EmptyArtShape } from "@sigo/brand";
import type * as React from "react";

import { cn } from "../lib/utils.ts";

interface EmptyPageProps extends Omit<React.ComponentProps<"section">, "title"> {
  /** What the page is for. A page that could not load has no picture. */
  art?: EmptyArtShape;
  /** Invites to fill the page; also names the region. */
  title: string;
  /** One line that says what will be here. */
  detail: string;
  /** The detail tells of a problem and is announced. */
  alert?: boolean;
}

/**
 * A whole page with nothing on it (rule M9, decision 0185): a picture in the colors of the mark, a title, one line
 * and, as children, the button that fills it. An empty list or menu inside a page uses `EmptyState`.
 */
function EmptyPage({
  art,
  title,
  detail,
  alert = false,
  className,
  children,
  ...props
}: EmptyPageProps) {
  return (
    <section
      data-slot="empty-page"
      aria-label={title}
      className={cn(
        "flex min-h-0 flex-1 flex-col items-center justify-center px-10 pb-24 text-center",
        className,
      )}
      {...props}
    >
      {/* In a low window the picture gives way, so the button stays on the page. */}
      {art && (
        <svg
          viewBox={art === "mark" ? "-15 -15 54 54" : "0 0 24 24"}
          aria-hidden="true"
          className={cn(
            "min-h-0",
            art === "mark" ? "-mt-27 -mb-32 size-120 max-w-full" : "mb-5 size-46",
          )}
        >
          {(["light", "dark"] as const).map((background) => (
            <g
              key={background}
              className={background === "light" ? "in-[.dark]:hidden" : "not-in-[.dark]:hidden"}
            >
              {emptyArtDots(art, background).map(({ x, y, r, fill, opacity }) => (
                <circle key={`${x} ${y}`} cx={x} cy={y} r={r} fill={fill} fillOpacity={opacity} />
              ))}
            </g>
          ))}
        </svg>
      )}
      <h2 className="relative m-0 text-title-lg font-semibold tracking-[-0.01em] text-balance text-fg">
        {title}
      </h2>
      <p
        role={alert ? "alert" : undefined}
        className="relative m-0 mt-1 max-w-120 text-body leading-5 text-balance text-fg-muted"
      >
        {detail}
      </p>
      {children && (
        <div className="relative mt-4.5 flex flex-wrap justify-center gap-2">{children}</div>
      )}
    </section>
  );
}

export { EmptyPage };
export type { EmptyPageProps };
