import { SigoFiles } from "sigo-native";

import { toast } from "../ui/index.ts";

/** Copy for each code of `LocalFileError` in `sigo-native/src/local_files.rs`. */
const FAILURE_COPY = {
  invalid_path: {
    problem: "its path can't be used",
    nextStep: "Rename it without special characters, then try again.",
  },
  not_found: {
    problem: "it isn't there anymore",
    nextStep: "Check whether it was moved or deleted, then try again.",
  },
  not_file: { problem: "it isn't a file", nextStep: "Use Reveal in Finder instead." },
  not_directory: {
    problem: "it isn't a folder",
    nextStep: "Check whether the folder was replaced, then try again.",
  },
  package: {
    problem: "it's an app or another package",
    nextStep: "Open it from Finder if you trust it.",
  },
  not_local: {
    problem: "it isn't on this computer",
    nextStep: "Open it on the computer that has it.",
  },
  failed: {
    problem: "macOS refused",
    nextStep: "Check that an app can open it, then try again.",
  },
} as const satisfies Readonly<
  Record<string, { readonly problem: string; readonly nextStep: string }>
>;

type LocalFileFailure = keyof typeof FAILURE_COPY;

function parseFailure(code: string): LocalFileFailure {
  return Object.hasOwn(FAILURE_COPY, code) ? (code as LocalFileFailure) : "failed";
}

/** Says what stopped a local file action and what to do next. */
function describeLocalFileFailure(
  path: string,
  failure: LocalFileFailure,
): { readonly title: string; readonly description: string } {
  const name = path.split("/").findLast((part) => part.length > 0) ?? "the item";
  const { problem, nextStep } = FAILURE_COPY[failure];
  return { title: `Couldn't open ${name}: ${problem}`, description: nextStep };
}

async function report(path: string, action: Promise<string | null>): Promise<void> {
  let code: string | null;
  try {
    code = await action;
  } catch {
    // The native call itself failed, so macOS never saw the path.
    code = "failed";
  }
  if (code !== null) {
    toast({ ...describeLocalFileFailure(path, parseFailure(code)), tone: "danger" });
  }
}

/** Opens a local folder itself in Finder. */
export function openInFinder(path: string): void {
  void report(path, SigoFiles.openInFinder(path));
}

/** Selects a local file or folder in Finder. */
export function revealInFinder(path: string): void {
  void report(path, SigoFiles.revealInFinder(path));
}

/** Opens the local file shown in File Peek in its default app. */
export function openPeekedFile(path: string): void {
  void report(path, SigoFiles.openFilePeekExternally());
}
