// CLI option parser, multi-display / single-display refresh target resolver, Zod report schema,
// and Markdown summary formatter for the 94-pane desktop benchmark (SIGO-458).
export {
  DEFAULT_BENCH_OUT_DIR,
  parseBenchCliOptions,
  type BenchCliOptions,
} from "./report/options.ts";
export { resolveRefreshTargets } from "./report/refresh.ts";
export {
  connectedDisplaySchema,
  k2pDriverSchema,
  k2pTierResultSchema,
  workloadMeasurementSchema,
  workbench94ReportSchema,
  type ConnectedDisplayInfo,
  type K2pDriver,
  type K2pTierResult,
  type RefreshPlan,
  type RefreshTarget,
  type Workbench94Report,
  type WorkloadMeasurement,
} from "./report/schema.ts";
export {
  fmt,
  formatEffectiveRate,
  formatK2pDriverCell,
  formatReportK2pDriverSummary,
  formatVerifiedDomSummary,
  renderWorkbench94MarkdownReport,
} from "./report/markdown.ts";
