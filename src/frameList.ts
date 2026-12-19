import {
  JSONRPCClient,
  JSONRPCServer,
  JSONRPCServerAndClient,
  type TypedJSONRPCServerAndClient,
} from "json-rpc-2.0";
import * as vscode from "vscode";
import type CaptureSession from "./captureSession";
import {
  buildColumns,
  profileColumnEntries,
  type AddedColumn,
} from "./columnSetup";
import { framePage } from "./framePaging";
import type { FrameSelection } from "./frameSelection";
import {
  personalConfigDirectory,
  preferencesFilePath,
  writeColumnPreferences,
} from "./profilePreferences";
import type {
  FrameListMethods,
  FrameListWebviewMethods,
  InitResponse,
  ProfileSelection,
} from "./types/frameList";
import type { FrameResponse, FramesResponse, TreeNode } from "./types/sharkd";
import { webviewHtml } from "./webviewHtml";
import type { FilterHistory } from "./filterHistory";
import type {
  FilterMode,
  FilterOperation,
  FilterState,
} from "./types/displayFilter";
import { combineFilter } from "./filterSyntax";
import { isFilterable, resolveCellFilter } from "./cellFilter";
import { selectProfile } from "./profilePicker";

/** The pane's column layout overrides, scoped to one Wireshark profile. */
interface ColumnOverrides {
  added: AddedColumn[];
  removed: string[];
  renamed: Map<string, string>;
  order: string[] | null;
}

export default class FrameList {
  #rpc: TypedJSONRPCServerAndClient<FrameListMethods, FrameListWebviewMethods>;
  #frame?: FrameResponse;
  #frameId?: number;
  #cellTree?: { id: number; tree: TreeNode[] };
  #pendingFrame?: { id: number; promise: Promise<FrameResponse> };
  #disposed = false;
  #initialized?: Promise<Omit<InitResponse, "filterState" | "history">>;
  #filter: FilterState = { filter: "", revision: 0, numRows: 0 };
  #applying = 0;
  #addedColumns: AddedColumn[] = [];
  #removedColumns: string[] = [];
  /** Per-pane column title overrides, keyed like removals. */
  #renamedColumns = new Map<string, string>();
  /** The user's drag arrangement as column keys; null keeps the default order. */
  #columnOrder: string[] | null = null;
  /** Column overrides parked for this pane's inactive profiles, by name. */
  #parkedColumns = new Map<string, ColumnOverrides>();
  #columnFields: Record<`column${number}`, string | number> = {};
  #disposables: vscode.Disposable[] = [];

  constructor(
    private readonly session: CaptureSession,
    private readonly panel: vscode.WebviewPanel,
    context: vscode.ExtensionContext,
    private readonly selection: FrameSelection,
    private readonly history: FilterHistory,
    private readonly onDispose?: () => void,
  ) {
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "dist")],
    };
    this.#rpc = new JSONRPCServerAndClient(
      new JSONRPCServer(),
      new JSONRPCClient(async (message) => {
        if (!this.#disposed) {
          await panel.webview.postMessage(message);
        }
      }),
    );
    this.#disposables.push(
      history.onDidChange((items) => this.#rpc.notify("history", items)),
      panel.webview.onDidReceiveMessage((message) => {
        void this.#rpc.receiveAndSend(message);
      }),
      panel.onDidChangeViewState(() => {
        if (panel.active) {
          selection.activate(this, this.#frame);
        }
      }),
      panel.onDidDispose(() => {
        this.#disposed = true;
        this.#applying++;
        selection.clear(this);
        this.#rpc.rejectAllPendingRequests("Editor closed");
        this.#disposables.forEach((disposable) => {
          disposable.dispose();
        });
        this.session.dispose();
        this.onDispose?.();
      }),
    );
    if (panel.active) {
      selection.activate(this);
    }
    this.#rpc.addMethod("init", async () => {
      const init = await this.#init();
      if (!this.#filter.filter) {
        this.#filter.numRows = init.numRows;
      }
      return {
        ...init,
        filterState: { ...this.#filter },
        history: history.items,
      };
    });
    this.#rpc.addMethod("retry", () => {
      this.#reset();
    });
    this.#rpc.addMethod("selectProfile", () => this.chooseProfile());
    this.#rpc.addMethod("removeColumn", async ({ key }) => {
      // Re-hiding an already hidden column is a no-op; anything else must
      // resolve against the current column set so stale keys cannot accumulate.
      if (this.#removedColumns.includes(key)) {
        return;
      }
      const init = await this.#init();
      const column = key
        ? init.columns.find((candidate) => candidate.key === key)
        : undefined;
      if (!column) {
        throw new Error("Unknown column");
      }
      if (init.columns.length < 2) {
        throw new Error("The last remaining column cannot be removed");
      }
      if (column.kind === "temporary") {
        this.#addedColumns = this.#addedColumns.filter(
          (added) => added.field !== key,
        );
      } else {
        this.#removedColumns.push(key);
      }
      if (this.#columnOrder) {
        this.#columnOrder = this.#columnOrder.filter(
          (ordered) => ordered !== key,
        );
      }
      this.#renamedColumns.delete(key);
      this.#initialized = undefined;
      this.#rpc.notify("columnsChanged", undefined);
    });
    this.#rpc.addMethod("renameColumn", async ({ key }) => {
      const init = await this.#init();
      const column = init.columns.find(
        (candidate) => candidate.key === key && candidate.key !== "",
      );
      if (!column) {
        throw new Error("Unknown column");
      }
      const title = await vscode.window.showInputBox({
        prompt: "Column title",
        value: column.header,
        validateInput: (value) =>
          value.trim() ? undefined : "Title must not be empty",
      });
      if (title === undefined || title.trim() === column.header) {
        return;
      }
      this.#renamedColumns.set(key, title.trim());
      this.#initialized = undefined;
      this.#rpc.notify("columnsChanged", undefined);
    });
    this.#rpc.addMethod("resetColumns", () => {
      // Reset the pane's column layout to the profile default: unhide profile
      // columns, drop temporary additions and renames, and restore the
      // default order.
      if (
        this.#removedColumns.length === 0 &&
        this.#addedColumns.length === 0 &&
        this.#renamedColumns.size === 0 &&
        this.#columnOrder === null
      ) {
        return;
      }
      this.#removedColumns = [];
      this.#addedColumns = [];
      this.#renamedColumns.clear();
      this.#columnOrder = null;
      this.#initialized = undefined;
      this.#rpc.notify("columnsChanged", undefined);
    });
    this.#rpc.addMethod("orderColumns", ({ keys }) => {
      // The grid already shows this order; storing it must not remount the
      // grid mid-interaction, so nothing is notified — the next init picks
      // the arrangement up.
      if (
        !Array.isArray(keys) ||
        !keys.every((key) => typeof key === "string")
      ) {
        throw new Error("Invalid column order");
      }
      this.#columnOrder = keys;
      this.#initialized = undefined;
    });
    this.#rpc.addMethod("applyColumnsToProfile", async () => {
      try {
        await this.#applyColumnsToProfile();
      } catch (error) {
        // Same error surface as the tree view commands.
        void vscode.window.showErrorMessage(
          `Couldn’t apply columns to the Wireshark profile: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    });
    this.#rpc.addMethod(
      "filterFromCell",
      async ({ key, frame, mode, operation }) => {
        try {
          if (!Number.isSafeInteger(frame) || frame < 1) {
            throw new Error("Invalid frame number");
          }
          const expression = await this.#cellExpression(key, frame);
          await this.filterFromTree(expression, mode, operation);
        } catch (error) {
          // Same error surface as the tree view commands.
          void vscode.window.showErrorMessage(
            `Couldn’t ${mode} display filter: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      },
    );
    this.#rpc.addMethod("openSettings", async ({ setting }) => {
      const allowed = ["sharkd", "profile"];
      const query = allowed.includes(setting) ? `crumbs.${setting}` : "crumbs";
      await vscode.commands.executeCommand(
        "workbench.action.openSettings",
        query,
      );
    });
    this.#rpc.addMethod("showLog", async () => {
      await vscode.commands.executeCommand("crumbs.showOutput");
    });
    this.#rpc.addMethod("validateFilter", ({ filter }) =>
      session.filters.validate(filter),
    );
    this.#rpc.addMethod("completeFilter", ({ text, cursor }) =>
      session.filters.complete(text, cursor),
    );
    this.#rpc.addMethod("applyFilter", ({ filter }) =>
      this.#applyFilter(filter),
    );
    this.#rpc.addMethod("filterHistory", async ({ remove }) => {
      await history.remove(remove);
      return history.items;
    });
    this.#rpc.addMethod(
      "frames",
      async ({ startIndex, endIndex, revision }) => {
        const page = framePage(startIndex, endIndex);
        await this.#init();
        const filter = this.#filter;
        if (revision !== undefined && revision !== filter.revision) {
          throw new Error("Filter changed");
        }
        const { client } = await session.load();
        let frames: FramesResponse[];
        try {
          frames = await client.request("frames", {
            ...page,
            ...this.#columnFields,
            ...(filter.filter ? { filter: filter.filter } : {}),
          });
        } catch (error) {
          session.reportError(error);
          throw error;
        }
        return { frames, revision: filter.revision };
      },
    );
    this.#rpc.addMethod(
      "focus",
      async ({ frameId, reveal, revision: filterRevision }) => {
        if (this.#disposed || !panel.active) {
          return;
        }
        if (
          filterRevision !== undefined &&
          filterRevision !== this.#filter.revision
        ) {
          return;
        }
        const currentFilter = this.#filter.revision;
        if (!Number.isSafeInteger(frameId) || frameId < 1) {
          throw new Error("Invalid frame number");
        }
        if (this.#frameId === frameId && selection.frame === this.#frame) {
          // Moving between columns in one row must not re-fetch the packet.
          if (reveal) {
            await vscode.commands.executeCommand("frameTreeReveal");
          }
          return;
        }
        const revision = selection.begin(this);
        if (this.#pendingFrame?.id !== frameId) {
          const promise = session.load().then(({ client }) =>
            client.request("frame", {
              frame: frameId,
              bytes: true,
              proto: true,
            }),
          );
          this.#pendingFrame = { id: frameId, promise };
        }
        const pending = this.#pendingFrame;
        let frame: FrameResponse;
        try {
          frame = await pending.promise;
        } finally {
          if (this.#pendingFrame === pending) {
            this.#pendingFrame = undefined;
          }
        }
        if (
          this.#disposed ||
          currentFilter !== this.#filter.revision ||
          !selection.commit(this, revision, frame)
        ) {
          return;
        }
        this.#frame = frame;
        this.#frameId = frameId;
        session.filters.observe(frame);
        if (reveal) {
          await vscode.commands.executeCommand("frameTreeReveal");
        }
      },
    );
    // Install listeners and methods before the webview can send init.
    panel.webview.html = webviewHtml(
      panel.webview,
      vscode.Uri.joinPath(context.extensionUri, "dist", "framelist.js"),
    );
  }

  get isActive() {
    return this.panel.active;
  }

  /**
   * Scope the pane's column overrides to the profile they were made in:
   * park the active state under the old profile's name and restore whatever
   * was parked for the new one (the profile defaults when none). Changes
   * therefore never leak into other profiles, yet switching back to a
   * profile restores its overrides.
   */
  #swapProfileColumns(from: string, to: string) {
    if (
      this.#addedColumns.length > 0 ||
      this.#removedColumns.length > 0 ||
      this.#renamedColumns.size > 0 ||
      this.#columnOrder !== null
    ) {
      this.#parkedColumns.set(from, {
        added: this.#addedColumns,
        removed: this.#removedColumns,
        renamed: this.#renamedColumns,
        order: this.#columnOrder,
      });
    } else {
      this.#parkedColumns.delete(from);
    }
    const parked = this.#parkedColumns.get(to);
    this.#parkedColumns.delete(to);
    this.#addedColumns = parked?.added ?? [];
    this.#removedColumns = parked?.removed ?? [];
    this.#renamedColumns = parked?.renamed ?? new Map();
    this.#columnOrder = parked?.order ?? null;
  }

  /**
   * Open the profile picker for this pane. Accepting an item applies it to
   * this pane only and restarts its session once when the profile changed;
   * the webview is notified so it can reload. Cancelling changes nothing.
   * An active display filter is re-applied against the new profile's session.
   * Column overrides are scoped per profile: the old profile's are parked
   * and the new profile's restored, so layouts never leak across profiles.
   */
  async chooseProfile(): Promise<ProfileSelection> {
    const profile = await selectProfile(this.session.uri, {
      current: this.session.profile,
    });
    if (profile === undefined) {
      return { selected: false };
    }
    const previous = this.session.profile;
    const changed = profile !== previous;
    this.session.setProfile(profile);
    if (changed && !this.#disposed) {
      this.#swapProfileColumns(previous, profile);
      const previousFilter = this.#filter.filter;
      this.#reset();
      if (previousFilter) {
        try {
          await this.#applyFilter(previousFilter);
        } catch (error) {
          // The filter may reference fields unavailable in the new profile.
          this.session.reportError(error);
        }
      }
      this.#rpc.notify("profileChanged", { profile });
    }
    return { selected: true, profile, changed };
  }

  /**
   * Persist the pane's column layout to its Wireshark profile: write the
   * current column set (profile columns minus removals, plus temporary
   * additions as custom columns) to the profile's preferences file, drop the
   * per-pane overrides, and restart the session so the frame list reloads
   * from the profile — additions render as regular profile columns and the
   * modified-layout indicator clears. The active filter is re-applied.
   */
  async #applyColumnsToProfile() {
    if (this.#disposed) {
      return;
    }
    if (
      this.#removedColumns.length === 0 &&
      this.#addedColumns.length === 0 &&
      this.#renamedColumns.size === 0 &&
      this.#columnOrder === null
    ) {
      return;
    }
    const { status } = await this.session.load();
    const entries = profileColumnEntries(
      status,
      this.#removedColumns,
      this.#addedColumns,
      this.#columnOrder,
      this.#renamedColumns,
    );
    const config = vscode.workspace.getConfiguration(
      "crumbs",
      this.session.uri,
    );
    const tsharkPath =
      config.get<string>("tshark", "tshark").trim() || "tshark";
    const directory = await personalConfigDirectory(tsharkPath);
    const file = preferencesFilePath(directory, this.session.profile);
    await writeColumnPreferences(file, entries);
    // The profile now matches the pane: drop the overrides and restart so
    // sharkd reads the written preferences.
    this.#removedColumns = [];
    this.#addedColumns = [];
    this.#renamedColumns.clear();
    this.#columnOrder = null;
    const previousFilter = this.#filter.filter;
    this.#reset();
    if (previousFilter && !this.#disposed) {
      try {
        await this.#applyFilter(previousFilter);
      } catch (error) {
        // The filter may reference fields unavailable in the new column set.
        this.session.reportError(error);
      }
    }
    if (!this.#disposed) {
      this.#rpc.notify("columnsChanged", undefined);
    }
  }

  /**
   * Append a custom column to this pane's frame list. Spike semantics:
   * session-only — the column lasts until the pane is closed and survives
   * retries. Like all column overrides it is scoped to the profile active
   * when it was added: switching profiles parks it and switching back
   * restores it. The webview is notified so it reloads the grid with the
   * new column set. Adding the same field twice is a no-op.
   *
   * The column title is the readable field name from sharkd's field
   * registry (the same names Wireshark's GUI uses), falling back to the
   * field reference itself.
   */
  async addColumn(field: string) {
    if (
      this.#disposed ||
      this.#addedColumns.some((column) => column.field === field)
    ) {
      return;
    }
    let title = field;
    try {
      const { client } = await this.session.load();
      const response = await client.request("complete", { field });
      title = response.field?.find((entry) => entry.f === field)?.n ?? field;
    } catch (error) {
      this.session.reportError(error);
    }
    // Re-check after the await: the pane may have closed or the field may
    // have been added concurrently in the meantime.
    if (
      this.#disposed ||
      this.#addedColumns.some((column) => column.field === field)
    ) {
      return;
    }
    this.#addedColumns.push({ title, field });
    this.#initialized = undefined;
    this.#rpc.notify("columnsChanged", undefined);
  }

  async filterFromTree(
    expression: string,
    mode: FilterMode,
    operation: FilterOperation,
  ) {
    if (this.#disposed) {
      return;
    }
    const filter = combineFilter(this.#filter.filter, expression, operation);
    if (mode === "apply") {
      await this.#applyFilter(filter);
    } else {
      this.#applying++;
      this.panel.reveal(this.panel.viewColumn, false);
      this.#rpc.notify("prepareFilter", { filter });
    }
  }

  /**
   * Resolve a display filter from a frame-list cell against the frame's
   * protocol tree. sharkd builds tree node expressions with the same
   * function Wireshark's GUI uses for "Apply as Filter", so the raw field
   * value is filtered even when the column shows a resolved or formatted
   * display (MAC vendor names, hostnames, rounded times).
   */
  async #cellExpression(key: string, frameId: number): Promise<string> {
    if (!isFilterable(key)) {
      throw new Error("This column cannot be filtered");
    }
    const expression = resolveCellFilter(await this.#frameTree(frameId), key);
    if (!expression) {
      throw new Error(`Frame ${frameId} has no field matching this column`);
    }
    return expression;
  }

  /**
   * The protocol tree for a frame, reusing the selected frame's tree or the
   * last cell-filter lookup before asking sharkd. A frame's tree does not
   * change with the display filter, so the lookup survives filter changes
   * and is only dropped on reset.
   */
  async #frameTree(frameId: number): Promise<TreeNode[]> {
    if (this.#frameId === frameId && this.#frame?.tree) {
      return this.#frame.tree;
    }
    if (this.#cellTree?.id === frameId) {
      return this.#cellTree.tree;
    }
    const { client } = await this.session.load();
    const frame = await client.request("frame", {
      frame: frameId,
      proto: true,
    });
    const tree = frame.tree ?? [];
    this.#cellTree = { id: frameId, tree };
    return tree;
  }

  async #applyFilter(text: string) {
    const attempt = ++this.#applying;
    const filter = text.trim();
    const validation = await this.session.filters.validate(filter);
    if (!validation.valid) {
      throw new Error(validation.message ?? "Invalid display filter");
    }
    const numRows = await this.session.filters.count(filter);
    if (attempt !== this.#applying || this.#disposed) {
      throw new Error("Filter request superseded");
    }
    this.#filter = { filter, numRows, revision: this.#filter.revision + 1 };
    // A different result set invalidates row positions and pending packet selection.
    this.#frame = undefined;
    this.#frameId = undefined;
    this.#pendingFrame = undefined;
    if (this.selection.owner === this) {
      this.selection.activate(this);
    }
    this.#rpc.notify("filter", this.#filter);
    if (filter) {
      void this.history
        .add(filter)
        .catch((error) => this.session.reportError(error));
    }
    return this.#filter;
  }

  #reset() {
    this.session.reset();
    this.#applying++;
    this.#filter = {
      filter: "",
      numRows: 0,
      revision: this.#filter.revision + 1,
    };
    this.#initialized = undefined;
    this.#columnFields = {};
    this.#pendingFrame = undefined;
    this.#frame = undefined;
    this.#frameId = undefined;
    this.#cellTree = undefined;
    if (this.panel.active) {
      this.selection.activate(this);
    }
  }

  #init() {
    this.#initialized ??= Promise.resolve(
      vscode.window.withProgress<Omit<InitResponse, "filterState" | "history">>(
        {
          title: `Loading ${this.session.uri.fsPath}`,
          location: vscode.ProgressLocation.Notification,
        },
        async () => {
          try {
            const { analyse, info, status } = await this.session.load();
            const config = vscode.workspace.getConfiguration(
              "crumbs.frameList",
              this.session.uri,
            );
            const columns = buildColumns(
              info,
              status,
              this.#addedColumns,
              this.#removedColumns,
              this.#renamedColumns,
            );
            this.#columnFields = columns.fields;
            return {
              numRows: analyse.frames,
              columns: columns.columns,
              hiddenColumns: columns.hidden,
              renamedColumns: columns.renamed,
              colorCoding: config.get("colorCoding", true),
              profile: this.session.profile,
              columnOrder: this.#columnOrder,
            };
          } catch (error) {
            this.session.reportError(error);
            throw error;
          }
        },
      ),
    ).then(
      (result) => result,
      (error) => {
        this.#initialized = undefined;
        throw error;
      },
    );
    return this.#initialized;
  }
}
