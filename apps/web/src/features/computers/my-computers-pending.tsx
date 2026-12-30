import { cn, Skeleton } from "../../ui/index.ts";

/** My computers while its rows are read (WebEnvironments board, `loading`). */
export function MyComputersPending() {
  return (
    <div data-slot="my-computers-pending" className="min-h-full bg-surface-ground">
      <main data-layout="environments" aria-busy="true" className="flex flex-col gap-6">
        <h1 className="m-0 text-headline font-semibold text-fg">My computers</h1>
        <span role="status" className="sr-only">
          Loading
        </span>
        <div aria-hidden="true" className="flex flex-col">
          {["w-1/4", "w-1/6", "w-1/5"].map((width) => (
            <div key={width} className="flex min-h-14 items-center gap-3.5">
              <Skeleton className="h-2 w-4.5 rounded-capsule bg-fill-regular" />
              <Skeleton className={cn("h-2 rounded-capsule bg-fill-regular", width)} />
            </div>
          ))}
        </div>
      </main>
    </div>
  );
}
