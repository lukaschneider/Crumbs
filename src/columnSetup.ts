import type { InfoResponse, StatusResponse } from "./types/sharkd";
import type { ColumnMeta } from "./types/frameList";
import type { ProfileColumnEntry } from "./profilePreferences";
import { isFilterable } from "./cellFilter";

export interface AddedColumn {
  title: string;
  field: string;
}
export interface ColumnSetup {
  columns: ColumnMeta[];
  fields: Record<`column${number}`, string | number>;
  /** Number of profile columns filtered out by `removed`. */
  hidden: number;
  /** Number of columns with a per-pane renamed title. */
  renamed: number;
}

/** sharkd accepts at most 32 explicit columns per frames request. */
const MAX_COLUMNS = 32;

/**
 * Override keys for a profile's columns, derived from the reported formats.
 *
 * The format string alone is not unique — a profile may show the same field
 * in several columns (e.g. two "%m" columns) — so repeats after the first
 * get a "#N" suffix with their occurrence number ("%m", "%m#2", "%m#3").
 * The first occurrence keeps the plain format so keys, and therefore
 * per-pane overrides, keep matching across profile switches on a
 * best-effort per-occurrence basis. Columns whose format sharkd did not
 * report get an empty key. Cell filtering strips the suffix again (see
 * baseKey in cellFilter). Keys must be derived from the full column list,
 * before any removals are applied, so they stay stable while columns are
 * hidden.
 */
function columnKeys(formats: (string | undefined)[]): string[] {
  const seen = new Map<string, number>();
  return formats.map((format) => {
    const base = format
      ? format.startsWith("%Cus:")
        ? format.slice("%Cus:".length)
        : format
      : "";
    if (!base) {
      return "";
    }
    const occurrence = (seen.get(base) ?? 0) + 1;
    seen.set(base, occurrence);
    return occurrence === 1 ? base : `${base}#${occurrence}`;
  });
}

/**
 * Column headers and explicit columnN params for the frames request.
 *
 * sharkd uses the profile's default column set unless column0 is present,
 * in which case it switches to the explicit set entirely. So once the user
 * adds or hides a column, all remaining profile columns must be reconstructed
 * from status.column_info — standard formats resolve to their catalog index
 * in info.columns, custom "%Cus:field:occurrence" formats pass through as
 * "field:occurrence" — and the additions are appended as "field:0".
 *
 * With no additions and no removals the fields stay empty and sharkd keeps
 * using the profile defaults.
 *
 * Each column carries a stable key for per-pane overrides, derived by
 * columnKeys: the format string for profile columns (profile-independent,
 * so removals survive profile switches), disambiguated with a "#N" suffix
 * when a profile uses the same format for several columns, and the field
 * reference for additions. Columns whose format sharkd did not report get
 * an empty key and cannot be hidden or renamed; hiding, renaming, or adding
 * anything then still requires consistent column info, exactly like the
 * additions path always has. Renames replace the displayed header only —
 * the format (and thus the frames RPC fields) is unaffected.
 */
export function buildColumns(
  info: InfoResponse,
  status: StatusResponse,
  added: AddedColumn[],
  removed: readonly string[] = [],
  renamed: ReadonlyMap<string, string> = new Map(),
): ColumnSetup {
  const profileHeaders = status.columns ?? [];
  const profileColumns = status.column_info ?? [];
  const consistent = profileColumns.length === profileHeaders.length;
  const keys = columnKeys(
    profileHeaders.map((_, index) =>
      consistent ? profileColumns[index]?.format : undefined,
    ),
  );
  const profile: ColumnMeta[] = profileHeaders.map((header, index) => {
    const key = keys[index];
    return {
      key,
      header: renamed.get(key) ?? header,
      kind: "profile",
      filterable: isFilterable(key),
    };
  });
  const isHidden = (column: ColumnMeta) =>
    column.key !== "" && removed.includes(column.key);
  const visible = profile.filter((column) => !isHidden(column));
  const columns: ColumnMeta[] = [
    ...visible,
    ...added.map((column) => ({
      key: column.field,
      header: renamed.get(column.field) ?? column.title,
      kind: "temporary" as const,
      filterable: isFilterable(column.field),
    })),
  ];
  if (added.length === 0 && removed.length === 0 && renamed.size === 0) {
    return { columns, fields: {}, hidden: 0, renamed: 0 };
  }
  if (!consistent) {
    throw new Error("Inconsistent column info from sharkd");
  }
  if (columns.length > MAX_COLUMNS) {
    throw new Error(
      `sharkd supports at most ${MAX_COLUMNS} frame list columns`,
    );
  }
  const fields: Record<`column${number}`, string | number> = {};
  let target = 0;
  profile.forEach((column, index) => {
    if (isHidden(column)) {
      return;
    }
    const format = profileColumns[index].format;
    if (format.startsWith("%Cus:")) {
      fields[`column${target}`] = format.slice("%Cus:".length);
    } else {
      const catalogIndex = info.columns.findIndex(
        (candidate) => candidate.format === format,
      );
      if (catalogIndex < 0) {
        throw new Error(`Unknown profile column format: ${format}`);
      }
      fields[`column${target}`] = catalogIndex;
    }
    target++;
  });
  added.forEach((column) => {
    fields[`column${target}`] = `${column.field}:0`;
    target++;
  });
  return {
    columns,
    fields,
    hidden: profile.length - visible.length,
    renamed: renamed.size,
  };
}

/**
 * The column set to persist to a Wireshark profile: the profile's columns
 * minus the pane's removals, plus the pane's temporary additions as custom
 * columns, in the user's drag arrangement when one was reported (columns
 * without a saved position follow in their default relative order), with
 * per-pane renames applied to the titles. Additions become
 * "%Cus:field:0:R" — occurrence 0 shows all occurrences and R is the default
 * display, matching the "field:0" the frames RPC receives for them today.
 * Keys derive exactly like buildColumns so removals and renames match.
 */
export function profileColumnEntries(
  status: StatusResponse,
  removed: readonly string[],
  added: readonly AddedColumn[],
  order: readonly string[] | null,
  renamed: ReadonlyMap<string, string> = new Map(),
): ProfileColumnEntry[] {
  const headers = status.columns ?? [];
  const infos = status.column_info ?? [];
  if (infos.length !== headers.length) {
    throw new Error("Inconsistent column info from sharkd");
  }
  const keys = columnKeys(infos.map((info) => info.format));
  const keyed: (ProfileColumnEntry & { key: string })[] = [];
  headers.forEach((header, index) => {
    const info = infos[index];
    const key = keys[index];
    if (removed.includes(key)) {
      return;
    }
    keyed.push({
      key,
      title: renamed.get(key) ?? (info.title || header),
      format: info.format,
    });
  });
  for (const column of added) {
    keyed.push({
      key: column.field,
      title: renamed.get(column.field) ?? column.title,
      format: `%Cus:${column.field}:0:R`,
    });
  }
  if (order) {
    // Stable sort: arranged columns first in their saved positions, the rest
    // keep their default relative order at the end.
    const position = new Map(order.map((key, index) => [key, index]));
    keyed.sort(
      (a, b) =>
        (position.get(a.key) ?? order.length) -
        (position.get(b.key) ?? order.length),
    );
  }
  return keyed.map(({ title, format }) => ({ title, format }));
}
