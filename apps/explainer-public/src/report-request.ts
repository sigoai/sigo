import {
  PUBLIC_REPORT_DETAILS_LIMIT,
  publicReportSchema,
  type PublicReportIntake,
  type PublicReportResult,
} from "@sigo/explainers/contract";

const MAX_FORM_BYTES = PUBLIC_REPORT_DETAILS_LIMIT * 12 + 512;

async function readForm(request: Request): Promise<URLSearchParams | undefined> {
  if (!request.body) return;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return new URLSearchParams(body + decoder.decode());
      bytes += value.byteLength;
      if (bytes > MAX_FORM_BYTES) {
        await reader.cancel();
        return;
      }
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

export async function submitReport(
  request: Request,
  slug: string,
  projection: string,
  intake: PublicReportIntake | undefined,
): Promise<PublicReportResult> {
  const origin = new URL(request.url).origin;
  if (
    request.headers.get("Origin") !== origin ||
    request.headers.get("Content-Type")?.split(";", 1)[0] !== "application/x-www-form-urlencoded"
  )
    return "invalid";
  const source = request.headers.get("CF-Connecting-IP");
  if (!intake || !source) return "unavailable";
  const form = await readForm(request);
  if (!form || [...form.keys()].length !== 3) return "invalid";
  const report = publicReportSchema.safeParse({
    slug,
    projection: form.get("projection"),
    reason: form.get("reason"),
    details: form.get("details"),
  });
  if (!report.success) return "invalid";
  if (report.data.projection !== projection) return "stale";
  return intake.submit(report.data, source);
}
