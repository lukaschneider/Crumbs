import type { InfoResponse, StatusResponse } from "./types/sharkd";

export interface AddedColumn {
  title: string;
  field: string;
}

export interface ColumnSetup {
  headers: string[];
  fields: Record<`column${number}`, string | number>;
}

/** sharkd accepts at most 32 explicit columns per frames request. */
const MAX_COLUMNS = 32;

/**
 * Column headers and explicit columnN params for the frames request.
 *
 * sharkd uses the profile's default column set unless column0 is present,
 * in which case it switches to the explicit set entirely. So once the user
 * adds a column, all profile columns must be reconstructed from
 * status.column_info — standard formats resolve to their catalog index in
 * info.columns, custom "%Cus:field:occurrence" formats pass through as
 * "field:occurrence" — and the additions are appended as "field:0".
 *
 * With no additions the fields stay empty and sharkd keeps using the
 * profile defaults.
 */
export function buildColumns(
  info: InfoResponse,
  status: StatusResponse,
  added: AddedColumn[],
): ColumnSetup {
  const profileHeaders = status.columns ?? [];
  const headers = profileHeaders.concat(added.map((column) => column.title));
  if (added.length === 0) {
    return { headers, fields: {} };
  }
  if (headers.length > MAX_COLUMNS) {
    throw new Error(
      `sharkd supports at most ${MAX_COLUMNS} frame list columns`,
    );
  }
  const profileColumns = status.column_info ?? [];
  if (profileColumns.length !== profileHeaders.length) {
    throw new Error("Inconsistent column info from sharkd");
  }
  const fields: Record<`column${number}`, string | number> = {};
  profileColumns.forEach((column, index) => {
    if (column.format.startsWith("%Cus:")) {
      fields[`column${index}`] = column.format.slice("%Cus:".length);
      return;
    }
    const catalogIndex = info.columns.findIndex(
      (candidate) => candidate.format === column.format,
    );
    if (catalogIndex < 0) {
      throw new Error(`Unknown profile column format: ${column.format}`);
    }
    fields[`column${index}`] = catalogIndex;
  });
  added.forEach((column, offset) => {
    fields[`column${profileColumns.length + offset}`] = `${column.field}:0`;
  });
  return { headers, fields };
}
