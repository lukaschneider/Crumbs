import type * as sharkd from "./sharkd";
import type {
  FilterCompletions,
  FilterMode,
  FilterOperation,
  FilterState,
  FilterValidation,
} from "./displayFilter";

export interface ColumnMeta {
  /**
   * Stable identity for per-pane overrides: the column format for profile
   * columns, the field reference for temporary additions. When a profile
   * reuses one format for several columns, repeats after the first carry a
   * "#N" occurrence suffix ("%m", "%m#2") so every column is individually
   * addressable; cell filtering strips the suffix again. Empty when sharkd
   * did not report the column's format, in which case it cannot be hidden.
   */
  key: string;
  header: string;
  kind: "profile" | "temporary";
  /**
   * Whether a cell in this column can build a display filter, resolved by
   * the host from the frame's protocol tree.
   */
  filterable: boolean;
}

export interface InitResponse {
  numRows: number;
  columns: ColumnMeta[];
  /** Number of profile columns hidden by per-pane removals. */
  hiddenColumns: number;
  /** Number of columns with a per-pane renamed title. */
  renamedColumns: number;
  /** The user's drag arrangement as column keys; null keeps the default order. */
  columnOrder: string[] | null;
  colorCoding: boolean;
  profile: string;
  filterState: FilterState;
  history: string[];
}

export interface FramesRequest {
  startIndex: number;
  endIndex: number;
  revision?: number;
}

export interface FramesResponse {
  frames: sharkd.FramesResponse[];
  revision: number;
}

export interface FocusRequest {
  frameId: number;
  reveal: boolean;
  revision?: number;
}

export type ProfileSelection =
  | { selected: true; profile: string; changed: boolean }
  | { selected: false };

export type FrameListMethods = {
  init: () => InitResponse;
  retry: () => void;
  selectProfile: () => ProfileSelection;
  openSettings: (params: { setting: "sharkd" | "profile" }) => void;
  showLog: () => void;
  frames: (params: FramesRequest) => FramesResponse;
  focus: (params: FocusRequest) => void;
  validateFilter: (params: { filter: string }) => FilterValidation;
  completeFilter: (params: {
    text: string;
    cursor: number;
  }) => FilterCompletions;
  applyFilter: (params: { filter: string }) => FilterState;
  filterHistory: (params: { remove?: string }) => string[];
  removeColumn: (params: { key: string }) => void;
  renameColumn: (params: { key: string }) => void;
  resetColumns: () => void;
  orderColumns: (params: { keys: string[] }) => void;
  applyColumnsToProfile: () => void;
  filterFromCell: (params: {
    key: string;
    frame: number;
    mode: FilterMode;
    operation: FilterOperation;
  }) => void;
};

export type FrameListWebviewMethods = {
  filter: (state: FilterState) => void;
  prepareFilter: (params: { filter: string }) => void;
  history: (items: string[]) => void;
  profileChanged: (params: { profile: string }) => void;
  columnsChanged: () => void;
};
