import type { InfoResponse, StatusResponse } from "./types/sharkd";
import type { ColumnMeta } from "./types/frameList";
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
}

/** sharkd accepts at most 32 explicit columns per frames request. */
const MAX_COLUMNS = 32;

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
 * Each column carries a stable key for per-pane overrides: the format string
 * for profile columns (profile-independent, so removals survive profile
 * switches) and the field reference for additions. Columns whose format
 * sharkd did not report get an empty key and cannot be hidden; hiding or
 * adding anything then still requires consistent column info, exactly like
 * the additions path always has.
 */
export function buildColumns(
  info: InfoResponse,
  status: StatusResponse,
  added: AddedColumn[],
  removed: readonly string[] = [],
): ColumnSetup {
  const profileHeaders = status.columns ?? [];
  const profileColumns = status.column_info ?? [];
  const consistent = profileColumns.length === profileHeaders.length;
  const profile: ColumnMeta[] = profileHeaders.map((header, index) => {
    const format = consistent ? profileColumns[index]?.format : undefined;
    const key = format
      ? format.startsWith("%Cus:")
        ? format.slice("%Cus:".length)
        : format
      : "";
    return {
      key,
      header,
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
      header: column.title,
      kind: "temporary" as const,
      filterable: isFilterable(column.field),
    })),
  ];
  if (added.length === 0 && removed.length === 0) {
    return { columns, fields: {}, hidden: 0 };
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
  return { columns, fields, hidden: profile.length - visible.length };
}
