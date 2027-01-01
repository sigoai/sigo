import { Check } from "lucide-react";

import { cn } from "../../ui/index.ts";

/** The two screens in DeskDeviceRequest, joined by the pending or completed connection. */
export function ConnectionPicture({ cloud, connected }: { cloud: boolean; connected: boolean }) {
  return (
    <div aria-hidden="true" className="flex items-center gap-4">
      <svg
        className="h-16 w-11"
        viewBox="0 0 44 64"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      >
        <rect x="5" y="2" width="34" height="60" rx="8" />
        <path d="M18 8h8" />
      </svg>
      {connected ? (
        <Check className="size-7 text-status-done" />
      ) : (
        <span className="flex gap-1.5">
          {[1, 2, 3].map((n) => (
            <span key={n} className="size-1.25 rounded-capsule bg-fg-subtle" />
          ))}
        </span>
      )}
      {cloud ? (
        <svg
          className="h-16 w-18"
          viewBox="0 0 72 64"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        >
          <rect x="4" y="6" width="64" height="24" rx="6" />
          <rect x="4" y="34" width="64" height="24" rx="6" />
          <path d="M15 18h.01M15 46h.01M44 18h13M44 46h13" />
        </svg>
      ) : (
        <svg
          className="h-16 w-23"
          viewBox="0 0 92 64"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M13 50V12a6 6 0 0 1 6-6h54a6 6 0 0 1 6 6v38M3 54h86a7 7 0 0 1-7 6H10a7 7 0 0 1-7-6z" />
        </svg>
      )}
    </div>
  );
}

export function ConnectionSteps({ step }: { step: 1 | 2 | 3 }) {
  const labels = ["Signed in", step === 1 ? "Approve here" : "Approved", "Connected"];
  return (
    <ol
      aria-label="Steps"
      className="mt-6 mb-0 flex list-none flex-wrap items-center justify-center gap-2.5 p-0 text-body leading-5 text-fg-subtle"
    >
      {labels.map((label, index) => (
        <li
          key={label}
          aria-current={step === index ? "step" : undefined}
          className={cn(
            "flex items-center gap-1.5 whitespace-nowrap",
            step === index && "font-semibold text-fg",
          )}
        >
          {index > 0 && (
            <span aria-hidden="true" className="mr-1 h-px w-7 bg-line-control max-sm:hidden" />
          )}
          <span
            aria-hidden="true"
            className={cn(
              "grid size-4.5 place-items-center rounded-capsule text-caption font-semibold",
              index < step ? "text-status-done" : "bg-fill-regular text-fg-muted",
              step === index && "bg-fill-primary text-fg-on-primary",
            )}
          >
            {index < step ? <Check className="size-3.5" /> : index + 1}
          </span>
          {label}
        </li>
      ))}
    </ol>
  );
}
