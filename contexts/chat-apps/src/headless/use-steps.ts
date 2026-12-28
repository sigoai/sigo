import { useState } from "react";

import type { AnyStep } from "./dialogs.ts";

export interface Notice {
  readonly text: string;
  /** Without an account it is about the page. */
  readonly account?: string;
}

/** Where the owner is on the page, and what came of the last press. */
export interface Steps {
  readonly step: AnyStep | undefined;
  readonly notice: Notice | undefined;
  readonly problem: string | undefined;
  readonly busy: boolean;
  /** Begins something new, or goes on by a press. */
  readonly start: (step: AnyStep) => void;
  /** Goes on by itself, after a write. */
  readonly show: (step: AnyStep) => void;
  /** Back to the accounts. */
  readonly end: (notice?: Notice) => void;
  readonly setProblem: (problem: string | undefined) => void;
  /** One write at a time, and none without the computer. */
  readonly attempt: (work: () => Promise<void>, failed: (error: unknown) => void) => Promise<void>;
}

export function useSteps(offline: boolean): Steps {
  const [step, setStep] = useState<AnyStep>();
  const [notice, setNotice] = useState<Notice>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  return {
    step,
    notice,
    problem,
    busy,
    setProblem,
    show: setStep,
    start: (next) => {
      setProblem(undefined);
      setNotice(undefined);
      setStep(next);
    },
    end: (said) => {
      setStep(undefined);
      setProblem(undefined);
      if (said) setNotice(said);
    },
    attempt: async (work, failed) => {
      if (busy || offline) return;
      setBusy(true);
      setProblem(undefined);
      try {
        await work();
      } catch (error) {
        failed(error);
      } finally {
        setBusy(false);
      }
    },
  };
}
