// Presentation shape of the Chat view, shared with Web and Desktop through `@sigo/conversations/headless` (ADR-0012):
// `toChatEntries` maps conversation entries to it; fixtures write it directly.
export type {
  ChatEntry,
  ChatSpan,
  ChatSubagent,
  ChatSubagentStatus,
  ChatSubagentTool,
  ChatTool,
  ChatToolBlock,
  ChatToolKind,
  ChatToolLine,
  ChatToolStatus,
} from "@sigo/conversations/headless";
