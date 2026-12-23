import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import * as React from "react";

import { cn } from "./lib/utils.ts";

function PaginationRoot({ className, ...props }: React.ComponentProps<"nav">) {
  return (
    <nav
      role="navigation"
      aria-label="pagination"
      data-slot="pagination"
      className={cn("mx-auto flex w-full justify-center", className)}
      {...props}
    />
  );
}

function PaginationContent({ className, ...props }: React.ComponentProps<"ul">) {
  return (
    <ul
      data-slot="pagination-content"
      className={cn("flex flex-row items-center gap-1.5", className)}
      {...props}
    />
  );
}

function PaginationItem({ ...props }: React.ComponentProps<"li">) {
  return <li data-slot="pagination-item" {...props} />;
}

type PaginationLinkProps = {
  isActive?: boolean;
} & React.ComponentProps<"a">;

function PaginationLink({ className, isActive, href, onKeyDown, ...props }: PaginationLinkProps) {
  const link = href !== undefined;
  return (
    <a
      aria-current={isActive ? "page" : undefined}
      data-slot="pagination-link"
      data-active={isActive}
      href={href}
      role={link ? undefined : "link"}
      tabIndex={link ? props.tabIndex : 0}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented || event.target !== event.currentTarget) return;
        // Without href, browsers do not treat <a> as a button; add Enter / Space activation.
        if (!link && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          event.currentTarget.click();
        }
      }}
      className={cn(
        "inline-flex size-9 cursor-pointer items-center justify-center rounded-capsule bg-fill-regular text-body font-medium no-underline transition-colors",
        isActive ? "border-[1.5px] border-fg text-fg" : "text-fg-muted hover:text-fg",
        className,
      )}
      {...props}
    />
  );
}

function PaginationPrevious({ className, ...props }: React.ComponentProps<typeof PaginationLink>) {
  return (
    <PaginationLink aria-label="Go to previous page" className={className} {...props}>
      <ChevronLeftIcon className="size-4" />
    </PaginationLink>
  );
}

function PaginationNext({ className, ...props }: React.ComponentProps<typeof PaginationLink>) {
  return (
    <PaginationLink aria-label="Go to next page" className={className} {...props}>
      <ChevronRightIcon className="size-4" />
    </PaginationLink>
  );
}

function PaginationEllipsis({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      aria-hidden
      data-slot="pagination-ellipsis"
      className={cn(
        "inline-flex size-9 items-center justify-center rounded-capsule bg-fill-regular text-body font-medium text-fg-muted",
        className,
      )}
      {...props}
    >
      ...
      <span className="sr-only">More pages</span>
    </span>
  );
}

function getVisiblePages(current: number, total: number): number[] {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages = new Set([1, total]);
  for (let i = current - 1; i <= current + 1; i++) {
    if (i >= 1 && i <= total) pages.add(i);
  }
  const sorted = [...pages].sort((a, b) => a - b);
  const result: number[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    const prev = sorted[i - 1];
    if (cur === undefined) continue;
    if (i > 0 && prev !== undefined && cur - prev > 1) result.push(-1);
    result.push(cur);
  }
  return result;
}

type PaginationProps = {
  total: number;
  current: number;
  onPageChange: (page: number) => void;
  className?: string;
};

function Pagination({ total, current, onPageChange, className }: PaginationProps) {
  if (total <= 1) {
    return null;
  }

  const pages = getVisiblePages(current, total);

  return (
    <PaginationRoot className={className}>
      <PaginationContent>
        <PaginationItem>
          <PaginationPrevious onClick={() => current > 1 && onPageChange(current - 1)} />
        </PaginationItem>
        {pages.map((page, i) =>
          page === -1 ? (
            // oxlint-disable-next-line react/no-array-index-key -- Ellipsis has no page number; its position is its identity.
            <PaginationItem key={`ellipsis-${i}`}>
              <PaginationEllipsis />
            </PaginationItem>
          ) : (
            <PaginationItem key={page}>
              <PaginationLink isActive={current === page} onClick={() => onPageChange(page)}>
                {page}
              </PaginationLink>
            </PaginationItem>
          ),
        )}
        <PaginationItem>
          <PaginationNext onClick={() => current < total && onPageChange(current + 1)} />
        </PaginationItem>
      </PaginationContent>
    </PaginationRoot>
  );
}

export {
  Pagination,
  PaginationRoot,
  PaginationContent,
  PaginationLink,
  PaginationItem,
  PaginationPrevious,
  PaginationNext,
  PaginationEllipsis,
};
