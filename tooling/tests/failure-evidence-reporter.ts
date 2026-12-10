import { relative } from "node:path";
import process from "node:process";

import type { Reporter, TestCase, TestError, TestResult } from "@playwright/test/reporter";

type FailureEvidence = {
  title: string;
  assertion: string;
  traces: string[];
  screenshots: string[];
};

function toDisplayPath(filePath: string): string {
  const rel = relative(process.cwd(), filePath);
  if (rel.length > 0 && !rel.startsWith("..") && !rel.startsWith("/")) {
    return rel;
  }
  return filePath;
}

function formatLocation(file: string, line: number): string {
  return `${toDisplayPath(file)}:${line}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findAssertionLocation(test: TestCase, errors: readonly TestError[]): string {
  for (const error of errors) {
    if (error.location?.file && typeof error.location.line === "number") {
      return formatLocation(error.location.file, error.location.line);
    }
  }
  const testFilePattern = new RegExp(`${escapeRegExp(test.location.file)}:(\\d+)`);
  for (const error of errors) {
    const match = error.stack?.match(testFilePattern);
    if (match?.[1]) {
      return formatLocation(test.location.file, Number.parseInt(match[1], 10));
    }
  }
  return formatLocation(test.location.file, test.location.line);
}

function formatTestTitle(test: TestCase): string {
  const parts = test.titlePath().filter((part) => part.length > 0);
  const [project, ...rest] = parts;
  if (project && rest.length > 0) {
    return `[${project}] ${rest.join(" > ")}`;
  }
  return test.title;
}

function collectAttachments(result: TestResult): { traces: string[]; screenshots: string[] } {
  const traces: string[] = [];
  const screenshots: string[] = [];
  for (const attachment of result.attachments) {
    if (!attachment.path) continue;
    const displayPath = toDisplayPath(attachment.path);
    if (attachment.name === "trace" || attachment.path.endsWith("trace.zip")) {
      traces.push(displayPath);
    } else if (attachment.name === "screenshot" || attachment.contentType.startsWith("image/")) {
      screenshots.push(displayPath);
    }
  }
  return { traces, screenshots };
}

export default class FailureEvidenceReporter implements Reporter {
  private readonly failures = new Map<string, FailureEvidence>();

  onTestEnd(test: TestCase, result: TestResult): void {
    if (result.status === "passed" || result.status === "skipped") {
      this.failures.delete(test.id);
      return;
    }
    const errors = result.errors.length > 0 ? result.errors : result.error ? [result.error] : [];
    const { traces, screenshots } = collectAttachments(result);
    this.failures.set(test.id, {
      title: formatTestTitle(test),
      assertion: findAssertionLocation(test, errors),
      traces,
      screenshots,
    });
  }

  onEnd(): void {
    if (this.failures.size === 0) return;
    const lines = ["", "Failure evidence:"];
    for (const failure of this.failures.values()) {
      lines.push(`- ${failure.title}`);
      lines.push(`  assertion: ${failure.assertion}`);
      for (const trace of failure.traces) {
        lines.push(`  trace: ${trace}`);
      }
      for (const screenshot of failure.screenshots) {
        lines.push(`  screenshot: ${screenshot}`);
      }
    }
    process.stdout.write(`${lines.join("\n")}\n`);
  }
}
