import type {
  ChangeAuthor,
  ChangeOp,
  ChangeRecord,
  ChangeValue,
  RestoreOutcome,
} from "./types";

/** Changes further apart than this belong to separate groups. */
const GROUP_GAP_MS = 5 * 60 * 1000;

/** Changes by one author without a long pause or another author in between. */
export interface ChangeGroup {
  author: ChangeAuthor;
  /** Newest first, never empty. */
  changes: ChangeRecord[];
}

/** Current text of a card or name of a column; `null` once it no longer exists. */
export type LabelLookup = (id: string) => string | null;

export interface DiffLine {
  type: "same" | "removed" | "added";
  text: string;
}

/** Split a newest-first history into groups that are restored together. */
export function groupChanges(changes: ChangeRecord[]): ChangeGroup[] {
  const groups: ChangeGroup[] = [];
  for (const change of changes) {
    const group = groups.at(-1);
    const next = group?.changes.at(-1);
    if (
      group &&
      next &&
      group.author.source === change.author.source &&
      group.author.id === change.author.id &&
      Date.parse(next.created_at) - Date.parse(change.created_at) <= GROUP_GAP_MS
    ) {
      group.changes.push(change);
    } else {
      groups.push({ author: change.author, changes: [change] });
    }
  }
  return groups;
}

/** Display name of an author. Reporters are recorded by id only, so their
 * registered name comes from `reporterNames`. */
export function authorName(
  author: ChangeAuthor,
  reporterNames: Record<string, string>,
): string {
  if (author.source === "reporter") return reporterNames[author.id] || "Reporter";
  return author.label || "MCP client";
}

const OP_LABELS: Record<ChangeOp, string> = {
  append_card: "Added card",
  patch_card: "Edited card",
  stream_card: "Streamed card",
  move_card: "Moved card",
  delete_card: "Deleted card",
  create_column: "Added column",
  update_column: "Edited column",
  move_column: "Moved column",
};

export function changeVerb(change: ChangeRecord): string {
  const { op, before, after } = change;
  if (op === "update_column" && before?.name !== after?.name) return "Renamed column";
  return OP_LABELS[op];
}

function firstLine(text: string): string {
  return text.trim().split("\n")[0].trim() || "(empty)";
}

/** One-line name of the card or column a change is about. */
export function changeTarget(change: ChangeRecord, label: LabelLookup): string {
  const recorded = [change.after, change.before]
    .flatMap((value) => [value?.content, value?.name])
    .find((text) => typeof text === "string");
  return firstLine(label(change.target_id) ?? String(recorded ?? "(no longer exists)"));
}

/** Human-readable lines for one side of a change, ready to be diffed. */
function valueLines(change: ChangeRecord, value: ChangeValue | null, label: LabelLookup): string[] {
  if (!value) return [];
  const name = (id: ChangeValue[string]) =>
    firstLine(label(String(id)) ?? "(no longer exists)");
  const lines: string[] = [];
  if ("column_id" in value) lines.push(`Column: ${name(value.column_id)}`);
  if ("after_card_id" in value) {
    lines.push(value.after_card_id === null ? "At the top" : `Below: ${name(value.after_card_id)}`);
  }
  if ("after_column_id" in value) {
    lines.push(
      value.after_column_id === null ? "First column" : `After: ${name(value.after_column_id)}`,
    );
  }
  if ("name" in value) lines.push(`Name: ${value.name}`);
  if ("description" in value) lines.push(`Description: ${value.description ?? "(none)"}`);
  if ("private" in value) lines.push(`Private: ${value.private ? "yes" : "no"}`);
  if ("card_count" in value) lines.push(`Cards: ${value.card_count}`);
  if ("content" in value) lines.push(...String(value.content).split("\n"));
  // A deletion records only the flag; the text is still on the card in the trash.
  if (value.deleted === false) {
    lines.push(...(label(change.target_id) ?? "(no longer exists)").split("\n"));
  }
  return lines;
}

/** What the external write changed. */
export function recordedDiff(change: ChangeRecord, label: LabelLookup): DiffLine[] {
  return diffLines(
    valueLines(change, change.before, label),
    valueLines(change, change.after, label),
  );
}

/** What restoring over the `current` value would change. */
export function restoreDiff(
  change: ChangeRecord,
  current: ChangeValue,
  label: LabelLookup,
): DiffLine[] {
  // A column update restores only the attributes it touched, and only those
  // are in `current`.
  const restored =
    change.before &&
    Object.fromEntries(Object.entries(change.before).filter(([key]) => key in current));
  // What would become readable comes along in `current` and stays as it is.
  const before = current.exposes ? { ...current, ...restored } : restored;
  return diffLines(valueLines(change, current, label), valueLines(change, before, label));
}

/** Above this many line pairs the longest-common-subsequence table is skipped. */
const MAX_DIFF_CELLS = 1_000_000;

/** Line diff with the shortest edit script. The lines between the common start
 * and end are shown as replaced as a whole when there are too many to compare. */
export function diffLines(before: string[], after: string[]): DiffLine[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end++;
  }
  const same = (text: string): DiffLine => ({ type: "same", text });
  return [
    ...before.slice(0, start).map(same),
    ...diffMiddle(before.slice(start, before.length - end), after.slice(start, after.length - end)),
    ...before.slice(before.length - end).map(same),
  ];
}

function diffMiddle(before: string[], after: string[]): DiffLine[] {
  const removed = (text: string): DiffLine => ({ type: "removed", text });
  const added = (text: string): DiffLine => ({ type: "added", text });
  const rows = before.length;
  const cols = after.length;
  if (rows === 0 || cols === 0 || rows * cols > MAX_DIFF_CELLS) {
    return [...before.map(removed), ...after.map(added)];
  }

  // common[i][j]: longest common subsequence of before[i..] and after[j..].
  const common = Array.from({ length: rows + 1 }, () => new Uint32Array(cols + 1));
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      common[i][j] =
        before[i] === after[j]
          ? common[i + 1][j + 1] + 1
          : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (before[i] === after[j]) {
      lines.push({ type: "same", text: before[i] });
      i++;
      j++;
    } else if (common[i + 1][j] >= common[i][j + 1]) {
      lines.push(removed(before[i++]));
    } else {
      lines.push(added(after[j++]));
    }
  }
  return [...lines, ...before.slice(i).map(removed), ...after.slice(j).map(added)];
}

/** Why a change was not restored, to follow the change's name. */
const REFUSALS: Record<Exclude<RestoreOutcome["status"], "restored">, string> = {
  changed: "changed since",
  already_restored: "already restored",
  locked: "being edited or streamed",
  in_trash: "in the trash",
  column_in_trash: "its column is in the trash",
  unavailable: "no longer exists",
};

export function refusalText(outcome: RestoreOutcome): string | null {
  if (outcome.status === "restored") return null;
  if (outcome.status === "changed") {
    if (outcome.current.exposes) return "agents could read it again";
    if (outcome.current.deleted) return "deleted again since";
  }
  return REFUSALS[outcome.status];
}

/** What the user agrees to by restoring over the `current` value. */
export function confirmationText(change: ChangeRecord, current: ChangeValue): string {
  if (current.exposes) {
    const cards = `${current.card_count} ${current.card_count === 1 ? "card" : "cards"}`;
    return change.target_kind === "column"
      ? `This column is private. Restoring makes it public: agents (MCP clients and Reporters) will be able to read it and its ${cards} again.`
      : "This card is in a private column. Restoring moves it to a public one: agents (MCP clients and Reporters) will be able to read it again.";
  }
  if (current.deleted) {
    const time = new Date(String(current.deleted_at)).toLocaleString();
    return `This card was brought back and deleted again on ${time}. Restoring takes it out of the trash:`;
  }
  return "Restoring replaces the current value as shown:";
}
