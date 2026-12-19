import {
  TASK_CATEGORY_LABELS,
  TASK_STATUS_CATEGORIES,
  type TaskStatusCategory,
  type TaskStatusRow,
} from "@sigo/tasks/contract";

export type StatusPickerMode = "menu" | "filter" | "role" | "delete";

export interface StatusPickerSource {
  readonly id?: string | undefined;
  readonly name: string;
  readonly taskCount?: number | undefined;
  readonly roles?: readonly string[] | undefined;
}

export interface StatusRowModel {
  readonly kind: "status";
  readonly key: string;
  readonly status: TaskStatusRow;
  readonly isOn: boolean;
  readonly isFaint: boolean;
  readonly isCurrent: boolean;
  readonly count: number;
  readonly pre: string;
  readonly hit: string;
  readonly post: string;
  readonly hasMatch: boolean;
  readonly matchPre: string;
  readonly matchHit: string;
  readonly matchPost: string;
}

export interface CategoryOptionModel {
  readonly kind: "category";
  readonly key: string;
  readonly category: TaskStatusCategory;
  readonly label: string;
  readonly count: number;
  readonly isOn: boolean;
  readonly aria: string;
  readonly statuses: readonly TaskStatusRow[];
  readonly firstStatus: TaskStatusRow | undefined;
}

export type PickerOptionModel = StatusRowModel | CategoryOptionModel;

export interface SectionModel {
  readonly category: TaskStatusCategory;
  readonly label: string;
  readonly option: CategoryOptionModel | undefined;
  readonly rows: readonly StatusRowModel[];
}

export interface StatusPickerModel {
  readonly sections: readonly SectionModel[];
  readonly navigable: readonly PickerOptionModel[];
}

export function toHighlightKey(value: string): string {
  return value.startsWith("status:") || value.startsWith("category:") ? value : "status:" + value;
}

export function splitText(text: string, hit: string): [string, string, string] {
  if (!hit) return [text, "", ""];
  const index = text.toLowerCase().indexOf(hit.toLowerCase());
  if (index < 0) return [text, "", ""];
  return [
    text.slice(0, index),
    text.slice(index, index + hit.length),
    text.slice(index + hit.length),
  ];
}

function matchesQuery(status: TaskStatusRow, queryLower: string): boolean {
  if (!queryLower) return true;
  return (status.name + " " + status.description).toLowerCase().includes(queryLower);
}

export function buildStatusPickerModel({
  statuses,
  mode,
  currentId,
  selectedIds,
  counts,
  keep,
  allowedStatusIds,
  query,
}: {
  readonly statuses: readonly TaskStatusRow[];
  readonly mode: StatusPickerMode;
  readonly currentId: string | null | undefined;
  readonly selectedIds: readonly string[] | undefined;
  readonly counts: ReadonlyMap<string, number> | undefined;
  readonly keep: ((status: TaskStatusRow) => boolean) | undefined;
  readonly allowedStatusIds: readonly string[] | undefined;
  readonly query: string;
}): StatusPickerModel {
  const multi = mode === "filter";
  const queryLower = query.toLowerCase();
  const allowedSet = allowedStatusIds === undefined ? undefined : new Set(allowedStatusIds);
  const liveStatuses = statuses.filter(
    (status) =>
      status.deletedAt === null &&
      status.mergedIntoId === null &&
      (keep === undefined || keep(status)) &&
      (allowedSet === undefined || allowedSet.has(status.id)),
  );
  const selectedSet = new Set(selectedIds ?? []);
  const sections: SectionModel[] = [];
  const navigable: PickerOptionModel[] = [];

  for (const category of TASK_STATUS_CATEGORIES) {
    const categoryStatuses = liveStatuses
      .filter((status) => status.category === category)
      .sort((left, right) => left.position - right.position || left.id.localeCompare(right.id));
    if (categoryStatuses.length === 0) continue;
    const visibleStatuses = categoryStatuses.filter((status) => matchesQuery(status, queryLower));
    if (visibleStatuses.length === 0) continue;
    const categoryLabel = TASK_CATEGORY_LABELS[category];
    const categorySelected =
      multi &&
      categoryStatuses.length > 0 &&
      categoryStatuses.every((status) => selectedSet.has(status.id));
    const categoryCount = categoryStatuses.reduce(
      (sum, status) => sum + (counts?.get(status.id) ?? 0),
      0,
    );
    let option: CategoryOptionModel | undefined;
    if (multi) {
      option = {
        kind: "category",
        key: "category:" + category,
        category,
        label: categoryLabel,
        count: categoryCount,
        isOn: categorySelected,
        aria: `Any ${categoryLabel} status, ${String(categoryCount)} Tasks`,
        statuses: categoryStatuses,
        firstStatus: categoryStatuses[0],
      };
      navigable.push(option);
    }
    const rows: StatusRowModel[] = [];
    for (const status of visibleStatuses) {
      const inName = !query || status.name.toLowerCase().includes(queryLower);
      const [pre, hit, post] = splitText(status.name, inName ? query : "");
      let matchPre = "";
      let matchHit = "";
      let matchPost = "";
      if (!inName) {
        const about = status.description;
        const at = about.toLowerCase().indexOf(queryLower);
        const from = at > 16 ? about.lastIndexOf(" ", at - 2) + 1 : 0;
        [matchPre, matchHit, matchPost] = splitText(
          (from ? "\u2026 " : "") + about.slice(from),
          query,
        );
      }
      const isCurrent = !multi && currentId === status.id;
      const row: StatusRowModel = {
        kind: "status",
        key: "status:" + status.id,
        status,
        isOn: categorySelected || selectedSet.has(status.id),
        isFaint: categorySelected,
        isCurrent,
        count: counts?.get(status.id) ?? 0,
        pre,
        hit,
        post,
        hasMatch: !inName,
        matchPre,
        matchHit,
        matchPost,
      };
      rows.push(row);
      navigable.push(row);
    }
    sections.push({ category, label: categoryLabel, option, rows });
  }
  return { sections, navigable };
}

export function defaultStatusPickerPlaceholder({
  mode,
  placeholder,
  source,
  sourceTaskCount,
}: {
  readonly mode: StatusPickerMode;
  readonly placeholder: string | undefined;
  readonly source: StatusPickerSource | undefined;
  readonly sourceTaskCount: number;
}): string {
  if (placeholder) return placeholder;
  if (mode === "filter") return "Filter by status";
  if (mode === "delete") {
    if (!source) return "Move to\u2026";
    if (sourceTaskCount === 0) return "Move its roles to\u2026";
    return `Move ${String(sourceTaskCount)} ${sourceTaskCount === 1 ? "Task" : "Tasks"} to\u2026`;
  }
  if (mode === "role") return "Pick a status\u2026";
  return "Change status\u2026";
}

export function statusPickerDialogLabel({
  mode,
  dialogLabel,
  source,
  placeholder,
}: {
  readonly mode: StatusPickerMode;
  readonly dialogLabel: string | undefined;
  readonly source: StatusPickerSource | undefined;
  readonly placeholder: string;
}): string {
  if (dialogLabel) return dialogLabel;
  if (source !== undefined) return `Move ${source.name} Tasks to`;
  if (mode === "filter") return "Filter by status";
  return placeholder.replace("\u2026", "").trim();
}

export function statusPickerCopy({
  mode,
  source,
  sourceTaskCount,
  activeStatus,
  outcome,
}: {
  readonly mode: StatusPickerMode;
  readonly source: StatusPickerSource | undefined;
  readonly sourceTaskCount: number;
  readonly activeStatus: TaskStatusRow | undefined;
  readonly outcome: string | ((active: TaskStatusRow | undefined) => string) | undefined;
}): { readonly outcomeText: string; readonly aboutText: string } {
  let outcomeText = "";
  let aboutText = "";
  if (mode === "delete" && source !== undefined) {
    if (activeStatus !== undefined) {
      const roles = source.roles ?? [];
      if (typeof outcome === "function") outcomeText = outcome(activeStatus);
      else if (outcome !== undefined) outcomeText = outcome;
      else if (sourceTaskCount > 0) {
        outcomeText = `${String(sourceTaskCount)} ${sourceTaskCount === 1 ? "Task" : "Tasks"} in ${source.name} will show ${activeStatus.name}. `;
      } else if (roles.length > 0) {
        outcomeText = `Roles now go to ${activeStatus.name}. `;
      }
      aboutText =
        sourceTaskCount > 0 && roles.length > 0
          ? `${roles.join(", ")} go there too.`
          : `${source.name} is deleted, and Undo brings it back.`;
    }
  } else if (activeStatus !== undefined) {
    aboutText = activeStatus.description;
  }
  if (outcomeText && aboutText && !/\s$/.test(outcomeText)) outcomeText += " ";
  return { outcomeText, aboutText };
}
