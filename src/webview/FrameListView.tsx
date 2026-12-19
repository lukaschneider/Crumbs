import {
  ColumnApiModule,
  ColumnAutoSizeModule,
  InfiniteRowModelModule,
  RowApiModule,
  RowSelectionModule,
  RowStyleModule,
  ScrollApiModule,
  themeQuartz,
  TooltipModule,
  ValidationModule,
  type GridApi,
  type IDatasource,
  type RowClassParams,
} from "ag-grid-community";
import { AgGridReact } from "ag-grid-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { TypedJSONRPCServerAndClient } from "json-rpc-2.0";
import type {
  FrameListMethods,
  FrameListWebviewMethods,
  InitResponse,
} from "../types/frameList";
import type { FilterOperation, FilterState } from "../types/displayFilter";
import { toGridRow, type GridRow } from "./frameListModel";
import { EmptyState } from "./EmptyState";
import { FilterBar } from "./FilterBar";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";
import { Tooltip, tooltipStyles } from "./Tooltip";
import { type CaptureError, describeCaptureError } from "./captureError";

declare const process: { env: Record<string, string> };
type Rpc = TypedJSONRPCServerAndClient<
  FrameListWebviewMethods,
  FrameListMethods
>;
const modules = [
  RowApiModule,
  InfiniteRowModelModule,
  RowStyleModule,
  RowSelectionModule,
  ScrollApiModule,
  ColumnAutoSizeModule,
  ColumnApiModule,
  TooltipModule,
  ...(process.env.NODE_ENV === "production" ? [] : [ValidationModule]),
];
const theme = themeQuartz.withParams({
  wrapperBorderRadius: 0,
  headerRowBorder: "1px var(--vscode-editorGroup-border) solid",
  headerColumnBorder: "1px var(--vscode-editorGroup-border) solid",
  headerColumnBorderHeight: "50%",
  iconColor: "var(--vscode-icon-foreground)",
  rowBorder: "var(--vscode-contrastBorder, transparent)",
  foregroundColor: "var(--vscode-editor-foreground)",
  backgroundColor: "var(--vscode-editor-background)",
  headerBackgroundColor: "var(--vscode-editorPane-background)",
  borderColor: "transparent",
  // Paint complete row states below, without AG Grid blending a second overlay.
  rowHoverColor: "transparent",
  selectedRowBackgroundColor: "transparent",
  rangeSelectionBorderColor:
    "var(--vscode-list-focusOutline, var(--vscode-focusBorder))",
  oddRowBackgroundColor: "var(--vscode-tree-tableOddRowsBackground)",
  headerFontFamily: "var(--vscode-font-family)",
  headerFontSize: "var(--vscode-font-size)",
  fontFamily: "var(--vscode-editor-font-family)",
  fontSize: "var(--vscode-editor-font-size)",
});
const rowSelection = {
  mode: "multiRow",
  checkboxes: false,
  headerCheckbox: false,
  enableClickSelection: true,
} as const;
const navigationKeys: Record<string, string> = {
  h: "ArrowLeft",
  j: "ArrowDown",
  k: "ArrowUp",
  l: "ArrowRight",
};
/** The tree view's filter operations, mirrored for frame-list cells. */
function sameKeys(a: string[], b: string[]) {
  return a.length === b.length && a.every((key, index) => key === b[index]);
}

const CELL_FILTER_OPERATIONS: { id: FilterOperation; label: string }[] = [
  { id: "selected", label: "Selected" },
  { id: "not", label: "Not selected" },
  { id: "and", label: "…and selected" },
  { id: "or", label: "…or selected" },
  { id: "and-not", label: "…and not selected" },
  { id: "or-not", label: "…or not selected" },
];
const getRowStyle = ({ data }: RowClassParams<GridRow>) => ({
  // Let CSS choose a complete foreground/background pair for each row state.
  // Reset absent values as AG Grid can reuse rows when loading another page.
  "--crumbs-packet-background": data?.background ?? "initial",
  "--crumbs-packet-foreground": data?.foreground ?? "initial",
});

const rowStyles = `
.frame-list-grid .ag-row {
  --crumbs-row-background: var(--crumbs-packet-background, var(--vscode-editor-background));
  background-color: var(--vscode-editor-background);
  background-image: linear-gradient(var(--crumbs-row-background), var(--crumbs-row-background));
  color: var(--crumbs-packet-foreground, var(--vscode-editor-foreground));
}
.frame-list-grid .ag-row-odd {
  --crumbs-row-background: var(--crumbs-packet-background, var(--vscode-tree-tableOddRowsBackground, var(--vscode-editor-background)));
}
/* The grid's spacer after the last column must not hide the row highlight. */
.frame-list-grid .ag-row:not(.ag-header-row)::after {
  background-color: transparent;
}
/* Theme overlays are designed for the editor surface, not arbitrary packet
   colors. Composite each state once over that surface, across the entire row. */
.frame-list-grid .ag-row-hover {
  --crumbs-row-background: var(--vscode-list-hoverBackground, transparent);
  color: var(--vscode-list-hoverForeground, var(--vscode-editor-foreground));
  outline: 1px dashed var(--vscode-contrastActiveBorder, transparent);
  outline-offset: -1px;
}
.frame-list-grid .ag-row-selected {
  --crumbs-row-background: var(--vscode-list-activeSelectionBackground, var(--vscode-editor-selectionBackground, transparent));
  color: var(--vscode-list-activeSelectionForeground, var(--vscode-editor-foreground));
  outline: none;
  --ag-row-border-color: transparent;
}
/* Outline the selected block, not each row. ensureDomOrder keeps sibling
   selectors aligned with the displayed rows as the grid virtualizes them. */
.frame-list-grid .ag-row-selected::before {
  content: "";
  position: absolute;
  inset: 0;
  border: 1px solid var(--vscode-contrastActiveBorder, currentColor);
  z-index: 2;
  pointer-events: none;
}
.frame-list-grid .ag-row-selected + .ag-row-selected::before {
  border-top-width: 0;
}
.frame-list-grid .ag-row-selected:has(+ .ag-row-selected)::before {
  border-bottom-width: 0;
}
.frame-list-grid:not(:focus-within) .ag-row-selected {
  --crumbs-row-background: var(--vscode-list-inactiveSelectionBackground, var(--vscode-editor-background));
  color: var(--vscode-list-inactiveSelectionForeground, var(--vscode-editor-foreground));
}
/* Pinned columns must use the same opaque surface without covering its tint. */
.frame-list-grid .ag-row > :is(.ag-grid-pinned-left-cells, .ag-grid-pinned-right-cells) {
  background: inherit;
}
.frame-list-grid .ag-row > :is(.ag-grid-pinned-left-cells, .ag-grid-pinned-right-cells) > .ag-grid-container-wrapper {
  background: transparent;
}
/* Session-only columns added from the frame tree read as temporary. */
.frame-list-grid .ag-header-cell.temporary-column {
  font-style: italic;
}
.frame-list-grid .ag-header-cell.temporary-column .ag-header-cell-text {
  opacity: 0.65;
}
/* Tooltips should read like native VS Code hovers, not AG Grid popups. */
.frame-list-grid .ag-tooltip {
  background: var(--vscode-editorHoverWidget-background, var(--vscode-editor-background));
  border: 1px solid var(--vscode-editorHoverWidget-border, var(--vscode-contrastBorder, transparent));
  border-radius: 3px;
  color: var(--vscode-editorHoverWidget-foreground, var(--vscode-foreground));
  font-family: var(--vscode-font-family);
  font-size: var(--vscode-font-size, 13px);
  padding: 4px 8px;
  box-shadow: 0 2px 8px var(--vscode-widget-shadow, transparent);
}
`;

export function FrameListView({ rpc }: { rpc: Rpc }) {
  const [error, setError] = useState<CaptureError | null>(null);
  const [init, setInit] = useState<InitResponse | null>(null);
  const [filter, setFilter] = useState<FilterState | null>(null);
  const filterRef = useRef(filter);
  const [api, setApi] = useState<GridApi<GridRow> | null>(null);
  const initRef = useRef<InitResponse | null>(null);
  // Latest user column arrangement as column keys, so it survives any grid
  // remount (resets, error recovery, empty-result cycles). A write-through
  // cache of what was reported to the host; init.columnOrder catches up on
  // the next init.
  const columnOrder = useRef<string[] | null>(null);
  // Latest visual column order as keys, for the modified-layout indicator.
  const [visualKeys, setVisualKeys] = useState<string[] | null>(null);
  // Auto-size once per grid instance; a re-fired firstDataRendered (e.g. on
  // filter changes) must not wipe manually resized widths.
  const autoSizedApi = useRef<GridApi<GridRow> | null>(null);
  const [ready, setReady] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    column: number;
    kind: "header" | "cell";
    value?: string;
    frame?: number;
  } | null>(null);
  const [columnsMenu, setColumnsMenu] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const acceptFilter = useCallback((next: FilterState) => {
    if (filterRef.current && next.revision <= filterRef.current.revision) {
      return;
    }
    filterRef.current = next;
    setFilter(next);
    setReady(false);
  }, []);
  const resetLocal = useCallback(() => {
    filterRef.current = null;
    setFilter(null);
    setInit(null);
    setApi(null);
    setReady(false);
    setMenu(null);
    setColumnsMenu(null);
    // The next init carries the host's arrangement (kept across profile
    // switches, cleared by reset and apply).
    columnOrder.current = null;
    setVisualKeys(null);
    setAttempt((previous) => previous + 1);
    setError(null);
  }, []);
  useEffect(() => {
    initRef.current = init;
  }, [init]);
  // Report the arrangement to the host so it survives remounts, resets and
  // profile applies; the grid keeps its visual order either way. A destroying
  // grid must never break the triggering interaction.
  const reportColumnOrder = useCallback(
    (grid: GridApi<GridRow>) => {
      if (grid.isDestroyed() || !initRef.current) {
        return;
      }
      try {
        const keys = grid
          .getColumnState()
          .map((state) => initRef.current?.columns[Number(state.colId)]?.key)
          .filter((key): key is string => key !== undefined);
        columnOrder.current = keys;
        setVisualKeys(keys);
        void Promise.resolve(rpc.request("orderColumns", { keys })).catch(
          () => {
            // Best-effort sync: the grid keeps its visual order regardless.
          },
        );
      } catch {
        // Ignore: the arrangement simply is not captured this time.
      }
    },
    [rpc],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retrying must reinitialize the same RPC connection.
  useEffect(() => {
    let active = true;
    rpc.addMethod("filter", acceptFilter);
    rpc.addMethod("profileChanged", () => {
      if (active) {
        resetLocal();
      }
    });
    rpc.addMethod("columnsChanged", () => {
      if (active) {
        resetLocal();
      }
    });
    void Promise.resolve(rpc.request("init")).then(
      (result) => {
        if (!active) {
          return;
        }
        setInit(result);
        acceptFilter(result.filterState);
      },
      (reason) => {
        if (active) {
          setError(describeCaptureError(reason));
        }
      },
    );
    return () => {
      active = false;
      rpc.removeMethod("filter");
      rpc.removeMethod("profileChanged");
      rpc.removeMethod("columnsChanged");
    };
  }, [rpc, attempt, acceptFilter, resetLocal]);
  // Column defs only change when the grid or the column set changes. Filter
  // changes must not re-set them, or the user's arrangement would reset.
  useEffect(() => {
    if (!api || api.isDestroyed() || !init) {
      return;
    }
    // Render columns directly in the restored order: setting default-order
    // defs and reordering afterwards would visibly jump. The ref is a
    // write-through cache; init.columnOrder catches up on the next init.
    const saved = columnOrder.current ?? init.columnOrder;
    let indices = init.columns.map((_, index) => index);
    if (saved) {
      const indexByKey = new Map(
        init.columns.map((column, index) => [column.key, index] as const),
      );
      const restored = saved
        .map((key) => indexByKey.get(key))
        .filter((index): index is number => index !== undefined);
      const restoredSet = new Set(restored);
      // Columns without a saved position (new profile columns, additions)
      // follow the restored ones in their default relative order.
      indices = [
        ...restored,
        ...indices.filter((index) => !restoredSet.has(index)),
      ];
    }
    api.setGridOption(
      "columnDefs",
      indices.map((index) => {
        const column = init.columns[index];
        const temporary = column.kind === "temporary";
        return {
          headerName: column.header,
          colId: String(index),
          sortable: false,
          valueGetter: ({ data }) => data?.values[index],
          ...(temporary
            ? {
                headerClass: "temporary-column",
                headerTooltip: "Temporary — lost when this pane closes",
              }
            : {}),
        };
      }),
    );
    setVisualKeys(indices.map((index) => init.columns[index].key));
  }, [api, init]);
  useEffect(() => {
    if (!api || api.isDestroyed() || !init || !filter || !filter.numRows) {
      return;
    }
    let active = true;
    setReady(false);
    const source: IDatasource = {
      rowCount: filter.numRows,
      getRows: async (params) => {
        try {
          const result = await rpc.request("frames", {
            startIndex: params.startRow,
            endIndex: params.endRow,
            revision: filter.revision,
          });
          if (
            !active ||
            api.isDestroyed() ||
            result.revision !== filterRef.current?.revision
          ) {
            return;
          }
          params.successCallback(
            result.frames.map((frame) => toGridRow(frame, init.colorCoding)),
            filter.numRows,
          );
          setReady(true);
        } catch (reason) {
          if (
            !active ||
            api.isDestroyed() ||
            filter.revision !== filterRef.current?.revision
          ) {
            return;
          }
          params.failCallback();
          setError(describeCaptureError(reason));
        }
      },
    };
    api.setGridOption("datasource", source);
    api.ensureIndexVisible(0, "top");
    return () => {
      active = false;
    };
  }, [api, init, filter, rpc]);
  const focus = (frameId: number | undefined, reveal: boolean) => {
    if (frameId === undefined || !ready || !filter) {
      return;
    }
    void Promise.resolve(
      rpc.request("focus", { frameId, reveal, revision: filter.revision }),
    ).catch((reason) => setError(describeCaptureError(reason)));
  };
  const retry = async () => {
    setRetrying(true);
    try {
      await rpc.request("retry");
      resetLocal();
    } catch (reason) {
      setError(describeCaptureError(reason));
    } finally {
      setRetrying(false);
    }
  };
  const chooseProfile = async () => {
    setSelecting(true);
    try {
      // The extension applies the choice to this capture and notifies
      // profileChanged when a restart is needed.
      await rpc.request("selectProfile");
    } catch (reason) {
      setError(describeCaptureError(reason));
    } finally {
      setSelecting(false);
    }
  };
  const action = (request: PromiseLike<unknown>) => {
    void Promise.resolve(request).catch((reason) =>
      setError(describeCaptureError(reason)),
    );
  };
  if (error) {
    return (
      <EmptyState
        icon={error.icon}
        title={error.title}
        description={error.description}
        hint={error.hint}
        details={error.details}
        alert
        busy={retrying}
      >
        <button
          className="state-button"
          type="button"
          disabled={retrying}
          onClick={() => {
            void retry();
          }}
        >
          {retrying ? "Retrying…" : "Try again"}
        </button>
        {error.setting === "profile" ? (
          <button
            className="state-link"
            type="button"
            disabled={selecting}
            onClick={() => {
              void chooseProfile();
            }}
          >
            {selecting ? "Choosing…" : "Choose profile"}
          </button>
        ) : error.setting ? (
          <button
            className="state-link"
            type="button"
            onClick={() =>
              action(
                rpc.request("openSettings", {
                  setting: error.setting ?? "sharkd",
                }),
              )
            }
          >
            Open settings
          </button>
        ) : null}
        <button
          className="state-link"
          type="button"
          onClick={() => action(rpc.request("showLog"))}
        >
          Show log
        </button>
      </EmptyState>
    );
  }
  if (!init || !filter) {
    return (
      <EmptyState
        title="Opening capture…"
        description="Reading packet data with Wireshark."
        busy
      />
    );
  }
  const menuColumn = menu ? init.columns[menu.column] : undefined;
  const temporaryCount = init.columns.filter(
    (column) => column.kind === "temporary",
  ).length;
  // A drag arrangement counts as a modified layout until it is reset or
  // applied to the profile.
  const orderModified =
    visualKeys !== null &&
    !sameKeys(
      visualKeys,
      init.columns.map((column) => column.key),
    );
  const columnsDirty =
    init.hiddenColumns > 0 ||
    temporaryCount > 0 ||
    init.renamedColumns > 0 ||
    orderModified;
  const dirtyDetails = [
    init.hiddenColumns > 0 ? `${init.hiddenColumns} hidden` : "",
    temporaryCount > 0 ? `${temporaryCount} temporary` : "",
    init.renamedColumns > 0 ? `${init.renamedColumns} renamed` : "",
    orderModified ? "reordered" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const menuItems: ContextMenuItem[] = [];
  if (menu && menuColumn) {
    if (menu.kind === "cell") {
      // Cells offer the tree view's filter operations; the host resolves the
      // expression from the frame's protocol tree, so formatted cell displays
      // (vendor names, hostnames) filter by their raw value.
      const value = menu.value ?? "";
      const frame = menu.frame;
      const disabled = !menuColumn.filterable || !value || !frame;
      const submenu = (mode: "apply" | "prepare"): ContextMenuItem[] =>
        CELL_FILTER_OPERATIONS.map(({ id, label }) => ({
          label,
          onSelect: () =>
            action(
              rpc.request("filterFromCell", {
                key: menuColumn.key,
                frame: frame ?? 0,
                mode,
                operation: id,
              }),
            ),
        }));
      menuItems.push(
        { label: "Apply as filter", disabled, submenu: submenu("apply") },
        { label: "Prepare as filter", disabled, submenu: submenu("prepare") },
      );
    } else {
      // The host refuses to remove the last remaining column; mirror that here.
      const last = init.columns.length < 2;
      if (menuColumn.kind === "temporary") {
        menuItems.push({
          label: "Remove Column",
          disabled: last,
          onSelect: () =>
            action(rpc.request("removeColumn", { key: menuColumn.key })),
        });
      } else {
        menuItems.push({
          label: "Hide Column",
          // Columns without a reported format have no stable key to hide by.
          disabled: last || !menuColumn.key,
          onSelect: () =>
            action(rpc.request("removeColumn", { key: menuColumn.key })),
        });
      }
      menuItems.push({
        label: "Rename Column",
        // Columns without a reported format have no stable key to rename by.
        disabled: !menuColumn.key,
        onSelect: () =>
          action(rpc.request("renameColumn", { key: menuColumn.key })),
      });
      if (columnsDirty) {
        menuItems.push(
          {
            label: "Reset Columns",
            separatorBefore: true,
            onSelect: () => action(rpc.request("resetColumns")),
          },
          {
            label: "Apply to Wireshark Profile",
            onSelect: () => action(rpc.request("applyColumnsToProfile")),
          },
        );
      }
    }
  }
  return (
    <div
      data-vscode-context='{"preventDefaultContextMenuItems":true}'
      style={{ height: "100%", display: "flex", flexDirection: "column" }}
    >
      <style>{`
      ${rowStyles}
      ${tooltipStyles}
      .frame-footer { flex: none; display: flex; align-items: center; border-top: 1px solid var(--vscode-editorGroup-border); }
      .frame-count { margin-right: auto; padding: 5px 12px; font: 12px var(--vscode-font-family); color: var(--vscode-descriptionForeground); }
      .columns-dirty { flex: none; display: flex; align-items: center; border: 0; border-radius: 3px; margin: 2px 0 2px 4px; padding: 2px 4px; background: transparent; color: var(--vscode-problemsWarningIcon-foreground, var(--vscode-editorWarning-foreground, #cca700)); cursor: pointer; }
      .columns-dirty:hover { background: var(--vscode-toolbar-hoverBackground); }
      .columns-dirty svg { display: block; }
      .profile-button { flex: none; display: flex; align-items: center; gap: 5px; max-width: 45%; overflow: hidden; border: 0; border-radius: 3px; margin: 2px 4px; padding: 2px 7px; background: transparent; color: var(--vscode-foreground); cursor: pointer; font: 12px var(--vscode-font-family); }
      .profile-button:hover { background: var(--vscode-toolbar-hoverBackground); }
      .profile-button:disabled { opacity: .5; cursor: default; }
      .profile-button span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .profile-button svg { flex: none; opacity: .8; }
    `}</style>
      <FilterBar
        rpc={rpc}
        state={filter}
        initialHistory={init.history}
        onApplied={acceptFilter}
      />
      <div style={{ flex: 1, minHeight: 0, position: "relative", zIndex: 0 }}>
        {filter.numRows === 0 ? (
          <EmptyState
            icon={init.numRows === 0 ? "capture" : "no-matches"}
            title={
              init.numRows === 0
                ? "This capture is empty"
                : "No packets match this filter"
            }
            description={
              init.numRows === 0
                ? "There are no packets to display in this file."
                : "Edit or clear the display filter to show packets."
            }
          />
        ) : (
          <>
            {!ready && (
              <div style={{ position: "absolute", inset: 0 }}>
                <EmptyState
                  title="Loading packets…"
                  description="Reading packet data with Wireshark."
                  busy
                />
              </div>
            )}
            {/* biome-ignore lint/a11y/noStaticElementInteractions: The wrapper only delegates header right-clicks to the column menu; AG Grid owns the interactive roles inside. */}
            <div
              className="frame-list-grid"
              onContextMenu={(event) => {
                const target = event.target;
                if (!(target instanceof HTMLElement)) {
                  return;
                }
                // col-id is the column's index in init.columns, independent
                // of the user's drag arrangement. Headers get the column
                // menu, cells the filter menu.
                const header = target.closest(".ag-header-cell");
                const cell = header
                  ? null
                  : target.closest("[role='gridcell']");
                const colId = (header ?? cell)?.getAttribute("col-id");
                const index =
                  colId === null || colId === undefined
                    ? Number.NaN
                    : Number(colId);
                if (!Number.isInteger(index) || !init.columns[index]) {
                  return;
                }
                event.preventDefault();
                event.stopPropagation();
                // The row-id attribute carries the frame number (getRowId).
                const rowId = cell
                  ?.closest("[role='row']")
                  ?.getAttribute("row-id");
                const frame =
                  rowId === null || rowId === undefined
                    ? undefined
                    : Number(rowId);
                setMenu({
                  x: event.clientX,
                  y: event.clientY,
                  column: index,
                  kind: header ? "header" : "cell",
                  value: cell ? (cell.textContent ?? "").trim() : undefined,
                  frame:
                    cell && frame !== undefined && Number.isSafeInteger(frame)
                      ? frame
                      : undefined,
                });
              }}
              onKeyDownCapture={(event) => {
                const key = navigationKeys[event.key];
                if (
                  !key ||
                  event.altKey ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.shiftKey ||
                  event.nativeEvent.isComposing ||
                  !(event.target instanceof HTMLElement) ||
                  !event.target.matches(
                    '[role="gridcell"], [role="columnheader"]',
                  )
                ) {
                  return;
                }
                event.preventDefault();
                event.stopPropagation();
                // Reuse grid navigation, including scrolling and virtual rows.
                event.target.dispatchEvent(
                  new KeyboardEvent("keydown", {
                    key,
                    code: key,
                    bubbles: true,
                    cancelable: true,
                    repeat: event.repeat,
                  }),
                );
              }}
              style={{
                height: "100%",
                visibility: ready ? "visible" : "hidden",
              }}
            >
              <AgGridReact<GridRow>
                key={attempt}
                ensureDomOrder
                cacheBlockSize={100}
                cacheOverflowSize={1}
                getRowId={({ data }) => String(data.id)}
                getRowStyle={getRowStyle}
                headerHeight={35}
                maxBlocksInCache={10}
                maxConcurrentDatasourceRequests={1}
                modules={modules}
                onCellDoubleClicked={(event) => focus(event.data?.id, true)}
                onCellKeyDown={(event) => {
                  const keyEvent = event.event as KeyboardEvent | undefined;
                  if (keyEvent?.key === "Enter" && !keyEvent.isComposing) {
                    keyEvent.preventDefault();
                    focus(event.data?.id, true);
                  }
                }}
                onCellFocused={(event) => {
                  if (event.rowIndex !== null && !event.rowPinned) {
                    focus(
                      event.api.getDisplayedRowAtIndex(event.rowIndex)?.data
                        ?.id,
                      false,
                    );
                  }
                }}
                onFirstDataRendered={(event) => {
                  if (autoSizedApi.current !== event.api) {
                    autoSizedApi.current = event.api;
                    event.api.autoSizeAllColumns();
                  }
                }}
                onColumnMoved={(event) => reportColumnOrder(event.api)}
                onGridReady={(event) => setApi(event.api)}
                rowHeight={30}
                rowModelType="infinite"
                rowSelection={rowSelection}
                suppressDragLeaveHidesColumns
                theme={theme}
                tooltipShowDelay={500}
              />
            </div>
          </>
        )}
      </div>
      <div className="frame-footer">
        <div className="frame-count" aria-live="polite">
          {filter.numRows.toLocaleString()} of {init.numRows.toLocaleString()}{" "}
          packets{filter.filter ? " · Filter active" : ""}
        </div>
        {columnsDirty ? (
          <Tooltip
            text={`Column layout modified (${dirtyDetails}) — click to reset or apply to the Wireshark profile`}
          >
            <button
              type="button"
              className="columns-dirty"
              aria-label="Column layout options"
              aria-haspopup="menu"
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                setColumnsMenu({ x: rect.left, y: rect.top });
              }}
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
                focusable="false"
              >
                <rect
                  x="2"
                  y="3"
                  width="12"
                  height="10"
                  rx="2"
                  stroke="currentColor"
                  strokeWidth="1.5"
                />
                <path
                  d="M6.5 3v10M10.5 3v10"
                  stroke="currentColor"
                  strokeWidth="1.5"
                />
              </svg>
            </button>
          </Tooltip>
        ) : null}
        <Tooltip text="Wireshark profile for this pane — click to change">
          <button
            className="profile-button"
            type="button"
            disabled={selecting}
            onClick={() => {
              void chooseProfile();
            }}
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              aria-hidden="true"
              focusable="false"
            >
              <circle cx="8" cy="5.25" r="2.75" />
              <path d="M3.5 13.5a4.5 4.5 0 0 1 9 0" />
            </svg>
            <span>{init.profile || "Default"}</span>
          </button>
        </Tooltip>
      </div>
      {menu && menuColumn ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems}
          onClose={() => setMenu(null)}
        />
      ) : null}
      {columnsMenu ? (
        <ContextMenu
          x={columnsMenu.x}
          y={columnsMenu.y}
          flipUp
          items={[
            {
              label: "Reset Columns",
              onSelect: () => action(rpc.request("resetColumns")),
            },
            {
              label: "Apply to Wireshark Profile",
              onSelect: () => action(rpc.request("applyColumnsToProfile")),
            },
          ]}
          onClose={() => setColumnsMenu(null)}
        />
      ) : null}
    </div>
  );
}
