import type { ReactNode } from "react";

/** A state within a page: title + demo area. Titles are written in Chinese; component names and prop values go in `code`. */
export function GalleryState({
  title,
  code,
  children,
}: {
  title: string;
  /** Component name or prop value for this state, displayed verbatim after the title. */
  code?: string;
  children: ReactNode;
}) {
  return (
    <section data-gallery-state={code ?? title} className="flex flex-col gap-2">
      <h2>
        {title}
        {code && <code className="ml-2">{code}</code>}
      </h2>
      <div className="flex flex-wrap items-start gap-3">{children}</div>
    </section>
  );
}

/** Fixed-width demo container so content does not stretch full-page and vary screenshots with viewport size. */
export function GalleryBox({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return <div className={wide ? "w-full max-w-2xl" : "w-80"}>{children}</div>;
}
