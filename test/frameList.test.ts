/** biome-ignore-all lint/style/useNamingConvention: Mocks mirror sharkd's snake_case wire format. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import { JSONRPCClient } from "json-rpc-2.0";
import { EventEmitter, commands, window } from "./vscode";
import FrameList from "../src/frameList";
import type CaptureSession from "../src/captureSession";
import { FrameSelection } from "../src/frameSelection";
import type { FrameResponse } from "../src/types/sharkd";
import type { ColumnMeta } from "../src/types/frameList";
import type { FilterValidation } from "../src/types/displayFilter";
import { FilterHistory } from "../src/filterHistory";
import FrameTreeProvider from "../src/frameTreeProvider";
import type {
  FrameTreeDataProvider,
  FrameTreeItem,
} from "../src/frameTreeDataProvider";
import { selectProfile } from "../src/profilePicker";
import {
  personalConfigDirectory,
  preferencesFilePath,
  writeColumnPreferences,
} from "../src/profilePreferences";

vi.mock("../src/profilePicker", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/profilePicker")>();
  return { ...actual, selectProfile: vi.fn() };
});

vi.mock("../src/profilePreferences", () => ({
  personalConfigDirectory: vi.fn(),
  preferencesFilePath: vi.fn(),
  writeColumnPreferences: vi.fn(),
}));

// Column metadata the mock session's status reports: formats %m, %t, %s.
const profileColumns = [
  { key: "%m", header: "Number", kind: "profile", filterable: true },
  { key: "%t", header: "Time", kind: "profile", filterable: true },
  { key: "%s", header: "Source", kind: "profile", filterable: true },
];

function editor(
  request = vi.fn().mockResolvedValue([]),
  shared?: {
    session?: CaptureSession;
    selection: FrameSelection;
    history: FilterHistory;
  },
) {
  const incoming = new EventEmitter<unknown>();
  const state = new EventEmitter<void>();
  const closed = new EventEmitter<void>();
  const rpc = new JSONRPCClient((message) => incoming.fire(message));
  const panel = {
    active: true,
    reveal: vi.fn(),
    webview: {
      options: {},
      html: "",
      cspSource: "https://webview.example",
      asWebviewUri: (uri: vscode.Uri) => uri,
      postMessage: vi.fn(async (message) => {
        rpc.receive(message);
        return true;
      }),
      onDidReceiveMessage: incoming.event,
    },
    onDidChangeViewState: state.event,
    onDidDispose: closed.event,
  };
  const session = {
    reset: vi.fn(),
    dispose: vi.fn(),
    reportError: vi.fn(),
    profile: "",
    setProfile: vi.fn(),
    uri: vscode.Uri.file("capture.pcap"),
    load: vi.fn(async () => ({
      client: { request },
      analyse: { frames: 10 },
      info: {
        columns: [
          { name: "Number", format: "%m" },
          { name: "Time", format: "%t" },
          { name: "Source", format: "%s" },
        ],
        ftypes: ["FTYPE_STRING", "FTYPE_UINT16"],
      },
      status: {
        frames: 10,
        duration: 0,
        columns: ["Number", "Time", "Source"],
        column_info: [
          { title: "Number", format: "%m", visible: true, display: "R" },
          { title: "Time", format: "%t", visible: true, display: "R" },
          { title: "Source", format: "%s", visible: true, display: "R" },
        ],
      },
    })),
    filters: {
      validate: vi.fn(async (): Promise<FilterValidation> => ({ valid: true })),
      count: vi.fn(async () => 3),
      observe: vi.fn(),
      complete: vi.fn(),
    },
  };
  // Behave like CaptureSession: setProfile changes the effective profile.
  session.setProfile.mockImplementation((profile: string | undefined) => {
    session.profile = profile ?? "";
  });
  const selection = shared?.selection ?? new FrameSelection();
  const history =
    shared?.history ??
    new FilterHistory({
      get: () => [],
      update: vi.fn(async () => {}),
      keys: () => [],
    } as unknown as vscode.Memento);
  const list = new FrameList(
    shared?.session ?? (session as unknown as CaptureSession),
    panel as unknown as vscode.WebviewPanel,
    { extensionUri: vscode.Uri.file("extension") } as vscode.ExtensionContext,
    selection,
    history,
  );
  return {
    rpc,
    panel,
    state,
    closed,
    selection,
    request,
    session,
    list,
    history,
  };
}

describe("frame list RPC", () => {
  it("routes native tree commands to the selected editor and ignores stale tree items", async () => {
    const { rpc, list, selection } = editor(
      vi
        .fn()
        .mockResolvedValue({ tree: [{ l: "Port", f: "udp.srcport == 53" }] }),
    );
    const subscriptions: vscode.Disposable[] = [];
    new FrameTreeProvider(
      { subscriptions } as vscode.ExtensionContext,
      selection,
    );
    await rpc.request("focus", { frameId: 1, reveal: false });
    const options = window.createTreeView.mock.calls.at(-1)?.[1] as {
      treeDataProvider: FrameTreeDataProvider;
    };
    const item = options.treeDataProvider.getChildren()[0];
    expect(item.contextValue).toBe("crumbsFilterable");
    const calls = commands.registerCommand.mock.calls as unknown as [
      string,
      (item: FrameTreeItem) => Promise<void>,
    ][];
    const prepare = calls.find(
      ([name]) => name === "crumbs.filter.prepare.or",
    )?.[1];
    expect(prepare).toBeDefined();
    const fromTree = vi.spyOn(list, "filterFromTree").mockResolvedValue();
    await prepare?.(item);
    expect(fromTree).toHaveBeenCalledWith("udp.srcport == 53", "prepare", "or");
    selection.activate(list, {
      tree: [{ l: "New port", f: "udp.srcport == 80" }],
    });
    await prepare?.(item);
    expect(fromTree).toHaveBeenCalledTimes(1);
    subscriptions.forEach((disposable) => {
      disposable.dispose();
    });
  });
  it("applies a tree field as a column on the active pane", async () => {
    const { rpc, selection, panel } = editor(
      vi.fn().mockResolvedValue({
        tree: [{ l: "Port", f: "udp.srcport == 53", fn: "udp.srcport" }],
      }),
    );
    const subscriptions: vscode.Disposable[] = [];
    new FrameTreeProvider(
      { subscriptions } as vscode.ExtensionContext,
      selection,
    );
    await rpc.request("focus", { frameId: 1, reveal: false });
    const options = window.createTreeView.mock.calls.at(-1)?.[1] as {
      treeDataProvider: FrameTreeDataProvider;
    };
    const item = options.treeDataProvider.getChildren()[0];
    const calls = commands.registerCommand.mock.calls as unknown as [
      string,
      (item: FrameTreeItem) => Promise<void>,
    ][];
    const applyColumn = calls.find(
      ([name]) => name === "crumbs.column.apply",
    )?.[1];
    expect(applyColumn).toBeDefined();
    await applyColumn?.(item);
    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ method: "columnsChanged" }),
    );
    expect(await rpc.request("init", undefined)).toMatchObject({
      columns: [
        ...profileColumns,
        {
          key: "udp.srcport",
          header: "udp.srcport",
          kind: "temporary",
          filterable: true,
        },
      ],
    });
    subscriptions.forEach((disposable) => {
      disposable.dispose();
    });
  });
  it("keeps split panes independent while sharing history and selection", async () => {
    const first = editor();
    const second = editor(vi.fn().mockResolvedValue([]), {
      selection: first.selection,
      history: first.history,
    });
    await Promise.all([
      first.rpc.request("init", undefined),
      second.rpc.request("init", undefined),
    ]);
    await first.rpc.request("applyFilter", { filter: "udp" });
    await second.rpc.request("applyFilter", { filter: "dns" });
    await first.rpc.request("frames", {
      startIndex: 0,
      endIndex: 100,
      revision: 1,
    });
    expect(first.request).toHaveBeenLastCalledWith("frames", {
      filter: "udp",
      limit: 100,
    });
    await second.rpc.request("frames", {
      startIndex: 0,
      endIndex: 100,
      revision: 1,
    });
    // Each pane pages through its own session, not the other pane's.
    expect(second.request).toHaveBeenLastCalledWith("frames", {
      filter: "dns",
      limit: 100,
    });
    expect(first.request).toHaveBeenCalledTimes(1);
    expect(first.history.items).toEqual(["dns", "udp"]);
    // A profile choice in one pane leaves the other pane untouched.
    vi.mocked(selectProfile).mockResolvedValue("Classic");
    await first.rpc.request("selectProfile", undefined);
    expect(first.session.setProfile).toHaveBeenCalledWith("Classic");
    expect(first.session.reset).toHaveBeenCalledOnce();
    expect(second.session.setProfile).not.toHaveBeenCalled();
    expect(second.session.reset).not.toHaveBeenCalled();
  });
  it("leaves results, history and selection intact when a filter is invalid", async () => {
    const { rpc, session, selection, history } = editor(
      vi.fn().mockResolvedValue({ bytes: "AA==" }),
    );
    await rpc.request("applyFilter", { filter: "udp" });
    await rpc.request("focus", { frameId: 1, reveal: false, revision: 1 });
    session.filters.validate.mockResolvedValueOnce({ valid: false });
    await expect(
      rpc.request("applyFilter", { filter: "udp ==" }),
    ).rejects.toThrow("Invalid");
    expect(selection.frame?.bytes).toBe("AA==");
    expect(history.items).toEqual(["udp"]);
    expect(await rpc.request("init", undefined)).toMatchObject({
      filterState: { filter: "udp", revision: 1 },
    });
  });
  it("rejects superseded applies and stale paging and packet selection", async () => {
    const { rpc, session, request, history, selection } = editor();
    let finish: (value: number) => void = () => {};
    session.filters.count.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const old = rpc.request("applyFilter", { filter: "tcp" });
    const rejected = expect(old).rejects.toThrow("superseded");
    await vi.waitFor(() =>
      expect(session.filters.count).toHaveBeenCalledTimes(1),
    );
    const state = await rpc.request("applyFilter", { filter: "udp" });
    finish(9);
    await rejected;
    expect(state).toMatchObject({ filter: "udp", numRows: 3, revision: 1 });
    expect(history.items).toEqual(["udp"]);
    await expect(
      rpc.request("frames", { startIndex: 0, endIndex: 100, revision: 0 }),
    ).rejects.toThrow("Filter changed");
    await rpc.request("focus", { frameId: 1, reveal: false, revision: 0 });
    expect(request).not.toHaveBeenCalled();
    expect(selection.frame).toBeUndefined();
  });
  it("prepares a grouped expression without applying or saving it", async () => {
    const { rpc, list, panel, history } = editor();
    await rpc.request("applyFilter", { filter: "tcp || udp" });
    await list.filterFromTree("udp.srcport == 53", "prepare", "and-not");
    expect(panel.reveal).toHaveBeenCalled();
    expect(panel.webview.postMessage).toHaveBeenCalledWith({
      jsonrpc: "2.0",
      method: "prepareFilter",
      params: { filter: "(tcp || udp) && !(udp.srcport == 53)" },
    });
    expect(history.items).toEqual(["tcp || udp"]);
    expect(await rpc.request("init", undefined)).toMatchObject({
      filterState: { filter: "tcp || udp", revision: 1 },
    });
  });
  it("restarts the session, clears stale selection, and reinitializes on retry", async () => {
    const { rpc, session, selection } = editor(
      vi.fn().mockResolvedValue({ bytes: "AA==" }),
    );
    await rpc.request("init", undefined);
    await rpc.request("focus", { frameId: 1, reveal: false });
    expect(selection.frame).toBeDefined();
    await rpc.request("retry", undefined);
    expect(session.reset).toHaveBeenCalledOnce();
    expect(selection.frame).toBeUndefined();
    const before = session.load.mock.calls.length;
    await rpc.request("init", undefined);
    expect(session.load).toHaveBeenCalledTimes(before + 1);
  });
  it("opens only supported settings and the diagnostic log", async () => {
    const { rpc } = editor();
    await rpc.request("openSettings", { setting: "profile" });
    expect(commands.executeCommand).toHaveBeenLastCalledWith(
      "workbench.action.openSettings",
      "crumbs.profile",
    );
    await rpc.request("openSettings", { setting: "unrelated-setting" });
    expect(commands.executeCommand).toHaveBeenLastCalledWith(
      "workbench.action.openSettings",
      "crumbs",
    );
    await rpc.request("showLog", undefined);
    expect(commands.executeCommand).toHaveBeenLastCalledWith(
      "crumbs.showOutput",
    );
  });
  it("reports the pane profile during init", async () => {
    const { rpc, session } = editor();
    session.profile = "Classic";
    expect(await rpc.request("init", undefined)).toMatchObject({
      profile: "Classic",
    });
  });
  it("leaves the session untouched when profile selection is cancelled", async () => {
    const { rpc, session } = editor();
    vi.mocked(selectProfile).mockResolvedValue(undefined);
    expect(await rpc.request("selectProfile", undefined)).toEqual({
      selected: false,
    });
    expect(session.reset).not.toHaveBeenCalled();
    expect(session.setProfile).not.toHaveBeenCalled();
  });
  it("applies a chosen profile to this pane and restarts it once", async () => {
    const { rpc, session, panel } = editor();
    vi.mocked(selectProfile).mockResolvedValue("Customers/ACME");
    expect(await rpc.request("selectProfile", undefined)).toEqual({
      selected: true,
      profile: "Customers/ACME",
      changed: true,
    });
    expect(session.setProfile).toHaveBeenCalledWith("Customers/ACME");
    expect(session.reset).toHaveBeenCalledOnce();
    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "profileChanged",
        params: { profile: "Customers/ACME" },
      }),
    );
  });
  it("keeps the active filter when changing profiles", async () => {
    const { rpc, session } = editor();
    await rpc.request("init", undefined);
    await rpc.request("applyFilter", { filter: "udp" });
    vi.mocked(selectProfile).mockResolvedValue("Classic");
    await rpc.request("selectProfile", undefined);
    // The filter is re-applied against the new profile's session.
    expect(session.filters.validate).toHaveBeenCalledWith("udp");
    expect(session.filters.count).toHaveBeenCalledWith("udp");
    // The init response still carries the active filter.
    expect(await rpc.request("init", undefined)).toMatchObject({
      filterState: { filter: "udp", numRows: 3 },
    });
  });
  it("continues without the filter when it is invalid in the new profile", async () => {
    const { rpc, session } = editor();
    await rpc.request("init", undefined);
    await rpc.request("applyFilter", { filter: "udp" });
    session.filters.validate.mockResolvedValueOnce({
      valid: false,
      message: "unknown field",
    });
    vi.mocked(selectProfile).mockResolvedValue("Classic");
    await rpc.request("selectProfile", undefined);
    expect(session.reportError).toHaveBeenCalled();
    expect(await rpc.request("init", undefined)).toMatchObject({
      filterState: { filter: "" },
    });
  });
  it("adds a session column and reloads with explicit column fields", async () => {
    const { rpc, request, panel, list } = editor();
    await rpc.request("init", undefined);
    await list.addColumn("udp.srcport");
    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ method: "columnsChanged" }),
    );
    expect(await rpc.request("init", undefined)).toMatchObject({
      columns: [
        ...profileColumns,
        {
          key: "udp.srcport",
          header: "udp.srcport",
          kind: "temporary",
          filterable: true,
        },
      ],
      hiddenColumns: 0,
    });
    await rpc.request("frames", { startIndex: 0, endIndex: 100 });
    expect(request).toHaveBeenLastCalledWith("frames", {
      limit: 100,
      column0: 0,
      column1: 1,
      column2: 2,
      column3: "udp.srcport:0",
    });
  });
  it("ignores duplicate column additions", async () => {
    const { rpc, list } = editor();
    await rpc.request("init", undefined);
    await list.addColumn("udp.srcport");
    await list.addColumn("udp.srcport");
    expect(await rpc.request("init", undefined)).toMatchObject({
      columns: [
        ...profileColumns,
        {
          key: "udp.srcport",
          header: "udp.srcport",
          kind: "temporary",
          filterable: true,
        },
      ],
      hiddenColumns: 0,
    });
  });
  it("titles added columns with the readable field name from sharkd", async () => {
    const { rpc, request, list } = editor(
      vi.fn(async (method: string) =>
        method === "complete"
          ? { field: [{ f: "udp.srcport", t: 5, n: "Source Port" }] }
          : [],
      ),
    );
    await rpc.request("init", undefined);
    await list.addColumn("udp.srcport");
    expect(request).toHaveBeenCalledWith("complete", {
      field: "udp.srcport",
    });
    expect(await rpc.request("init", undefined)).toMatchObject({
      columns: [
        ...profileColumns,
        {
          key: "udp.srcport",
          header: "Source Port",
          kind: "temporary",
          filterable: true,
        },
      ],
    });
  });
  it("falls back to the field reference when no readable name exists", async () => {
    const { rpc, list } = editor(
      vi.fn(async (method: string) =>
        method === "complete" ? { field: [] } : [],
      ),
    );
    await rpc.request("init", undefined);
    await list.addColumn("udp.srcport");
    expect(await rpc.request("init", undefined)).toMatchObject({
      columns: [
        ...profileColumns,
        {
          key: "udp.srcport",
          header: "udp.srcport",
          kind: "temporary",
          filterable: true,
        },
      ],
    });
  });
  it("hides a profile column per pane and reloads without it", async () => {
    const { rpc, request, panel } = editor();
    await rpc.request("init", undefined);
    await rpc.request("removeColumn", { key: "%t" });
    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ method: "columnsChanged" }),
    );
    expect(await rpc.request("init", undefined)).toMatchObject({
      columns: [profileColumns[0], profileColumns[2]],
      hiddenColumns: 1,
    });
    await rpc.request("frames", { startIndex: 0, endIndex: 100 });
    expect(request).toHaveBeenLastCalledWith("frames", {
      limit: 100,
      column0: 0,
      column1: 2,
    });
  });
  it("removes a temporary column again", async () => {
    const { rpc, request, list } = editor();
    await rpc.request("init", undefined);
    await list.addColumn("udp.srcport");
    await rpc.request("removeColumn", { key: "udp.srcport" });
    expect(await rpc.request("init", undefined)).toMatchObject({
      columns: profileColumns,
      hiddenColumns: 0,
    });
    // Without overrides sharkd uses the profile defaults again.
    await rpc.request("frames", { startIndex: 0, endIndex: 100 });
    expect(request).toHaveBeenLastCalledWith("frames", { limit: 100 });
  });
  it("restores hidden profile columns with resetColumns", async () => {
    const { rpc, request } = editor();
    await rpc.request("init", undefined);
    await rpc.request("removeColumn", { key: "%t" });
    await rpc.request("resetColumns", undefined);
    expect(await rpc.request("init", undefined)).toMatchObject({
      columns: profileColumns,
      hiddenColumns: 0,
    });
    await rpc.request("frames", { startIndex: 0, endIndex: 100 });
    expect(request).toHaveBeenLastCalledWith("frames", { limit: 100 });
  });
  it("resetColumns also drops temporary columns", async () => {
    const { rpc, request, list } = editor();
    await rpc.request("init", undefined);
    await list.addColumn("udp.srcport");
    await rpc.request("resetColumns", undefined);
    expect(await rpc.request("init", undefined)).toMatchObject({
      columns: profileColumns,
      hiddenColumns: 0,
    });
    await rpc.request("frames", { startIndex: 0, endIndex: 100 });
    expect(request).toHaveBeenLastCalledWith("frames", { limit: 100 });
  });
  it("does not reload when resetting without column overrides", async () => {
    const { rpc, panel } = editor();
    await rpc.request("init", undefined);
    panel.webview.postMessage.mockClear();
    await rpc.request("resetColumns", undefined);
    expect(panel.webview.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: "columnsChanged" }),
    );
  });
  it("scopes hidden columns to the profile they were hidden in", async () => {
    const { rpc, session } = editor();
    await rpc.request("init", undefined);
    await rpc.request("removeColumn", { key: "%t" });
    // Retries keep the override: the profile did not change.
    await rpc.request("retry", undefined);
    expect(await rpc.request("init", undefined)).toMatchObject({
      hiddenColumns: 1,
    });
    // Switching profiles parks the override instead of leaking it into the
    // new profile's layout.
    vi.mocked(selectProfile).mockResolvedValue("Classic");
    await rpc.request("selectProfile", undefined);
    expect(session.setProfile).toHaveBeenCalledWith("Classic");
    expect(await rpc.request("init", undefined)).toMatchObject({
      columns: profileColumns,
      hiddenColumns: 0,
    });
    // Switching back restores the parked override.
    vi.mocked(selectProfile).mockResolvedValue("");
    await rpc.request("selectProfile", undefined);
    expect(await rpc.request("init", undefined)).toMatchObject({
      columns: [profileColumns[0], profileColumns[2]],
      hiddenColumns: 1,
    });
  });
  it("refuses to remove the last remaining column or unknown keys", async () => {
    const { rpc } = editor();
    await rpc.request("init", undefined);
    await expect(rpc.request("removeColumn", { key: "%nope" })).rejects.toThrow(
      "Unknown column",
    );
    await rpc.request("removeColumn", { key: "%m" });
    await rpc.request("removeColumn", { key: "%t" });
    await expect(rpc.request("removeColumn", { key: "%s" })).rejects.toThrow(
      "last remaining column",
    );
    // Re-hiding an already hidden column is a silent no-op.
    await rpc.request("removeColumn", { key: "%m" });
    expect(await rpc.request("init", undefined)).toMatchObject({
      columns: [profileColumns[2]],
      hiddenColumns: 2,
    });
  });
  it("renames a profile column via the host input box", async () => {
    const { rpc, panel } = editor();
    await rpc.request("init", undefined);
    vi.mocked(window.showInputBox).mockResolvedValue("Timestamp");
    await rpc.request("renameColumn", { key: "%t" });
    expect(window.showInputBox).toHaveBeenCalledWith(
      expect.objectContaining({ value: "Time" }),
    );
    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ method: "columnsChanged" }),
    );
    expect(await rpc.request("init", undefined)).toMatchObject({
      columns: [
        profileColumns[0],
        { ...profileColumns[1], header: "Timestamp" },
        profileColumns[2],
      ],
      renamedColumns: 1,
    });
  });
  it("renameColumn is a no-op when cancelled or unchanged", async () => {
    const { rpc, panel } = editor();
    await rpc.request("init", undefined);
    panel.webview.postMessage.mockClear();
    // Cancelled.
    vi.mocked(window.showInputBox).mockResolvedValue(undefined);
    await rpc.request("renameColumn", { key: "%t" });
    // Unchanged.
    vi.mocked(window.showInputBox).mockResolvedValue("Time");
    await rpc.request("renameColumn", { key: "%t" });
    expect(panel.webview.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: "columnsChanged" }),
    );
    expect(await rpc.request("init", undefined)).toMatchObject({
      renamedColumns: 0,
    });
  });
  it("renameColumn rejects unknown keys", async () => {
    const { rpc } = editor();
    await rpc.request("init", undefined);
    await expect(
      rpc.request("renameColumn", { key: "%nope" }),
    ).rejects.toThrow("Unknown column");
  });
  it("resetColumns clears renames", async () => {
    const { rpc } = editor();
    await rpc.request("init", undefined);
    vi.mocked(window.showInputBox).mockResolvedValue("Timestamp");
    await rpc.request("renameColumn", { key: "%t" });
    await rpc.request("resetColumns", undefined);
    expect(await rpc.request("init", undefined)).toMatchObject({
      columns: profileColumns,
      renamedColumns: 0,
    });
  });
  it("removeColumn drops the rename for that column", async () => {
    const { rpc } = editor();
    await rpc.request("init", undefined);
    vi.mocked(window.showInputBox).mockResolvedValue("Timestamp");
    await rpc.request("renameColumn", { key: "%t" });
    await rpc.request("removeColumn", { key: "%t" });
    expect(await rpc.request("init", undefined)).toMatchObject({
      renamedColumns: 0,
    });
  });
  it("scopes renames to the profile they were made in", async () => {
    const { rpc, session } = editor();
    await rpc.request("init", undefined);
    vi.mocked(window.showInputBox).mockResolvedValue("Timestamp");
    await rpc.request("renameColumn", { key: "%t" });
    await rpc.request("retry", undefined);
    expect(await rpc.request("init", undefined)).toMatchObject({
      renamedColumns: 1,
    });
    vi.mocked(selectProfile).mockResolvedValue("Classic");
    await rpc.request("selectProfile", undefined);
    expect(session.setProfile).toHaveBeenCalledWith("Classic");
    expect(await rpc.request("init", undefined)).toMatchObject({
      columns: profileColumns,
      renamedColumns: 0,
    });
    // Switching back restores the parked rename.
    vi.mocked(selectProfile).mockResolvedValue("");
    await rpc.request("selectProfile", undefined);
    const restored = await rpc.request("init", undefined);
    expect(restored.renamedColumns).toBe(1);
    expect(restored.columns[1].header).toBe("Timestamp");
  });
  it("scopes temporary columns and drag order to their profile", async () => {
    const { rpc, list } = editor();
    await rpc.request("init", undefined);
    await list.addColumn("udp.srcport");
    await rpc.request("orderColumns", {
      keys: ["%s", "%m", "%t", "udp.srcport"],
    });
    // The other profile starts clean: no addition, no arrangement.
    vi.mocked(selectProfile).mockResolvedValue("Classic");
    await rpc.request("selectProfile", undefined);
    const other = await rpc.request("init", undefined);
    expect((other.columns as ColumnMeta[]).map((column) => column.key)).toEqual(
      ["%m", "%t", "%s"],
    );
    expect(other.columnOrder).toBeNull();
    // Switching back restores both.
    vi.mocked(selectProfile).mockResolvedValue("");
    await rpc.request("selectProfile", undefined);
    const restored = await rpc.request("init", undefined);
    expect(
      (restored.columns as ColumnMeta[]).map((column) => column.key),
    ).toEqual(["%m", "%t", "%s", "udp.srcport"]);
    expect(restored.columnOrder).toEqual(["%s", "%m", "%t", "udp.srcport"]);
  });
  it("handles profiles that reuse one format for several columns", async () => {
    // Mirrors a "CountOnly" profile: gui.column.format: "No.", "%m", "Count", "%m"
    const { rpc, session, request } = editor();
    session.load = vi.fn(async () => ({
      client: { request },
      analyse: { frames: 10 },
      info: {
        columns: [{ name: "Number", format: "%m" }],
        ftypes: ["FTYPE_STRING"],
      },
      status: {
        frames: 10,
        duration: 0,
        columns: ["No.", "Count"],
        column_info: [
          { title: "No.", format: "%m", visible: true, display: "R" },
          { title: "Count", format: "%m", visible: true, display: "R" },
        ],
      },
    }));
    const init = await rpc.request("init", undefined);
    expect(
      (init.columns as ColumnMeta[]).map((column) => column.key),
    ).toEqual(["%m", "%m#2"]);

    // Removing one occurrence leaves the other fully functional.
    await rpc.request("removeColumn", { key: "%m" });
    const afterRemoval = await rpc.request("init", undefined);
    expect(
      (afterRemoval.columns as ColumnMeta[]).map((column) => column.key),
    ).toEqual(["%m#2"]);
    expect(afterRemoval.columns[0].header).toBe("Count");
    expect(afterRemoval.hiddenColumns).toBe(1);

    // The last remaining column cannot be removed.
    await expect(
      rpc.request("removeColumn", { key: "%m#2" }),
    ).rejects.toThrow("last remaining column");

    // Renaming addresses each occurrence independently.
    await rpc.request("resetColumns", undefined);
    vi.mocked(window.showInputBox).mockResolvedValue("Total");
    await rpc.request("renameColumn", { key: "%m#2" });
    const afterRename = await rpc.request("init", undefined);
    expect(
      (afterRename.columns as ColumnMeta[]).map((column) => column.header),
    ).toEqual(["No.", "Total"]);
    expect(afterRename.renamedColumns).toBe(1);
  });
  // A tree shaped like real sharkd output for an Ethernet/IPv4/UDP frame.
  const cellTree = [
    { l: "Frame 1: 42 bytes", t: "proto", f: "frame", fn: "frame" },
    { l: "Frame Number: 1", f: "frame.number == 1", fn: "frame.number" },
    { l: "Ethernet II", t: "proto", f: "eth", fn: "eth" },
    {
      l: "Destination: CIMSYS_33:44:55 (00:11:22:33:44:55)",
      f: "eth.dst == 00:11:22:33:44:55",
      fn: "eth.dst",
    },
    {
      l: "Source: 66:77:88:99:aa:bb (66:77:88:99:aa:bb)",
      f: "eth.src == 66:77:88:99:aa:bb",
      fn: "eth.src",
    },
    { l: "Internet Protocol Version 4", t: "proto", f: "ip", fn: "ip" },
    {
      l: "Source Address: 192.0.2.1",
      f: "ip.src == 192.0.2.1",
      fn: "ip.src",
    },
    { l: "User Datagram Protocol", t: "proto", f: "udp", fn: "udp" },
    {
      l: "Source Port: 1234",
      f: "udp.srcport == 1234",
      fn: "udp.srcport",
    },
  ];
  const cellRequest = (tree: unknown = cellTree) =>
    vi.fn(async (method: string) => (method === "frame" ? { tree } : []));

  it("applies a filter resolved from the frame's protocol tree", async () => {
    const { rpc, request, session } = editor(cellRequest());
    await rpc.request("init", undefined);
    await rpc.request("filterFromCell", {
      key: "%s",
      frame: 1,
      mode: "apply",
      operation: "selected",
    });
    // The Source column resolves to the highest-layer address in the tree.
    expect(request).toHaveBeenCalledWith("frame", { frame: 1, proto: true });
    expect(session.filters.validate).toHaveBeenCalledWith(
      "ip.src == 192.0.2.1",
    );
    expect(await rpc.request("init", undefined)).toMatchObject({
      filterState: { filter: "ip.src == 192.0.2.1", numRows: 3 },
    });
    // A second lookup on the same frame reuses the cached tree.
    await rpc.request("filterFromCell", {
      key: "%m",
      frame: 1,
      mode: "apply",
      operation: "selected",
    });
    expect(
      request.mock.calls.filter(([method]) => method === "frame"),
    ).toHaveLength(1);
  });
  it("filters by the raw value behind resolved column displays", async () => {
    const { rpc, session } = editor(cellRequest());
    await rpc.request("init", undefined);
    await rpc.request("filterFromCell", {
      key: "%hd",
      frame: 1,
      mode: "apply",
      operation: "selected",
    });
    // The cell shows the vendor-resolved name; the tree expression carries
    // the raw address.
    expect(session.filters.validate).toHaveBeenCalledWith(
      "eth.dst == 00:11:22:33:44:55",
    );
  });
  it("filters the protocol column by the frame's highest-layer protocol", async () => {
    const { rpc, session } = editor(cellRequest());
    await rpc.request("init", undefined);
    await rpc.request("filterFromCell", {
      key: "%p",
      frame: 1,
      mode: "apply",
      operation: "selected",
    });
    expect(session.filters.validate).toHaveBeenCalledWith("udp");
    expect(await rpc.request("init", undefined)).toMatchObject({
      filterState: { filter: "udp" },
    });
  });
  it("prepares a cell filter combined with the current filter", async () => {
    const { rpc, panel } = editor(cellRequest());
    await rpc.request("init", undefined);
    await rpc.request("applyFilter", { filter: "udp" });
    await rpc.request("filterFromCell", {
      key: "%m",
      frame: 1,
      mode: "prepare",
      operation: "and",
    });
    expect(panel.reveal).toHaveBeenCalled();
    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "prepareFilter",
        params: { filter: "(udp) && (frame.number == 1)" },
      }),
    );
  });
  it("resolves custom columns by field and occurrence", async () => {
    const tree = [
      {
        l: "Source Port: 1234",
        f: "udp.srcport == 1234",
        fn: "udp.srcport",
      },
      { l: "Source Port: 53", f: "udp.srcport == 53", fn: "udp.srcport" },
    ];
    const { rpc, session } = editor(cellRequest(tree));
    await rpc.request("init", undefined);
    await rpc.request("filterFromCell", {
      key: "udp.srcport",
      frame: 1,
      mode: "apply",
      operation: "selected",
    });
    expect(session.filters.validate).toHaveBeenCalledWith(
      "udp.srcport == 1234",
    );
    await rpc.request("filterFromCell", {
      key: "udp.srcport:2",
      frame: 1,
      mode: "apply",
      operation: "selected",
    });
    expect(session.filters.validate).toHaveBeenCalledWith("udp.srcport == 53");
  });
  it("shows an error when the column is unfilterable or the frame has no matching field", async () => {
    const { rpc, session } = editor(
      cellRequest([{ l: "Frame 1", t: "proto", f: "frame", fn: "frame" }]),
    );
    await rpc.request("init", undefined);
    await rpc.request("filterFromCell", {
      key: "%q",
      frame: 1,
      mode: "apply",
      operation: "selected",
    });
    expect(window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("cannot be filtered"),
    );
    expect(session.filters.validate).not.toHaveBeenCalled();
    // A filterable column whose field is absent from the frame's tree.
    await rpc.request("filterFromCell", {
      key: "%s",
      frame: 1,
      mode: "apply",
      operation: "selected",
    });
    expect(window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("no field matching this column"),
    );
    expect(session.filters.validate).not.toHaveBeenCalled();
  });
  it("rejects invalid frame numbers", async () => {
    const { rpc, request } = editor(cellRequest());
    await rpc.request("init", undefined);
    await rpc.request("filterFromCell", {
      key: "%m",
      frame: 0,
      mode: "apply",
      operation: "selected",
    });
    expect(window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("Invalid frame number"),
    );
    expect(request).not.toHaveBeenCalledWith("frame", expect.anything());
  });
  it("does not restart when the chosen profile is already active", async () => {
    const { rpc, session, panel } = editor();
    session.profile = "Classic";
    vi.mocked(selectProfile).mockResolvedValue("Classic");
    expect(await rpc.request("selectProfile", undefined)).toEqual({
      selected: true,
      profile: "Classic",
      changed: false,
    });
    expect(session.setProfile).toHaveBeenCalledWith("Classic");
    expect(session.reset).not.toHaveBeenCalled();
    expect(panel.webview.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: "profileChanged" }),
    );
  });
  it("disposes the pane session when the editor closes", async () => {
    const { closed, session } = editor();
    closed.fire();
    expect(session.dispose).toHaveBeenCalledOnce();
  });
  it("initializes before script loading, uses bounded paging and profile columns", async () => {
    const { rpc, request, panel } = editor();
    expect(panel.webview.html).toContain("Content-Security-Policy");
    expect(panel.webview.html).toContain("defer");
    expect(await rpc.request("init", undefined)).toEqual({
      numRows: 10,
      columns: profileColumns,
      hiddenColumns: 0,
      renamedColumns: 0,
      columnOrder: null,
      colorCoding: true,
      profile: "",
      filterState: { filter: "", revision: 0, numRows: 10 },
      history: [],
    });
    await rpc.request("frames", { startIndex: 0, endIndex: 100 });
    await rpc.request("frames", { startIndex: 100, endIndex: 200 });
    expect(request).toHaveBeenNthCalledWith(1, "frames", {
      limit: 100,
    });
    expect(request).toHaveBeenNthCalledWith(2, "frames", {
      skip: 100,
      limit: 100,
    });
  });
  it("rejects invalid ranges without forwarding them", async () => {
    const { rpc, request } = editor();
    await expect(
      rpc.request("frames", { startIndex: -1, endIndex: 1 }),
    ).rejects.toThrow("Invalid");
    await expect(
      rpc.request("frames", { startIndex: 0, endIndex: 0 }),
    ).rejects.toThrow("Invalid");
    await expect(
      rpc.request("focus", { frameId: 0, reveal: false }),
    ).rejects.toThrow("Invalid");
    expect(request).not.toHaveBeenCalled();
  });
  it("keeps the newest response and restores cached selection on activation", async () => {
    const pending = new Map<number, (value: FrameResponse) => void>();
    const request = vi.fn(
      (_method, params) =>
        new Promise<FrameResponse>((resolve) =>
          pending.set(params.frame, resolve),
        ),
    );
    const { rpc, selection, panel, state } = editor(request);
    const first = rpc.request("focus", { frameId: 1, reveal: false });
    const second = rpc.request("focus", { frameId: 2, reveal: false });
    await vi.waitFor(() => expect(pending.size).toBe(2));
    pending.get(2)?.({ bytes: "second" });
    await second;
    pending.get(1)?.({ bytes: "first" });
    await first;
    expect(selection.frame?.bytes).toBe("second");
    panel.active = false;
    selection.activate({}, { bytes: "another editor" });
    panel.active = true;
    state.fire();
    expect(selection.frame?.bytes).toBe("second");
  });
  it("deduplicates concurrent and repeated requests for the same packet", async () => {
    const { rpc, request } = editor(
      vi.fn().mockResolvedValue({ bytes: "AA==" }),
    );
    await Promise.all([
      rpc.request("focus", { frameId: 1, reveal: false }),
      rpc.request("focus", { frameId: 1, reveal: true }),
    ]);
    await rpc.request("focus", { frameId: 1, reveal: false });
    expect(request).toHaveBeenCalledTimes(1);
    expect(commands.executeCommand).toHaveBeenCalledWith("frameTreeReveal");
  });
  it("ignores inactive panels and late responses after disposal", async () => {
    let finish: (frame: FrameResponse) => void = () => {};
    const { rpc, panel, request, closed, selection } = editor(
      vi.fn(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      ),
    );
    panel.active = false;
    await rpc.request("focus", { frameId: 1, reveal: false });
    expect(request).not.toHaveBeenCalled();
    panel.active = true;
    // Disposed webviews cannot receive the response, so observe the host state.
    rpc.notify("focus", { frameId: 1, reveal: false });
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    closed.fire();
    finish({ bytes: "late" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(selection.frame).toBeUndefined();
  });
});

describe("apply columns to profile", () => {
  beforeEach(() => {
    vi.mocked(personalConfigDirectory).mockResolvedValue(
      "/home/user/.config/wireshark",
    );
    vi.mocked(preferencesFilePath).mockImplementation((directory, profile) =>
      profile
        ? `${directory}/profiles/${profile}/preferences`
        : `${directory}/preferences`,
    );
    vi.mocked(writeColumnPreferences).mockResolvedValue(
      "/home/user/.config/wireshark/preferences",
    );
  });

  it("writes the pane's column set to the profile and restarts the session", async () => {
    const { rpc, list, session, panel } = editor();
    await rpc.request("init", undefined);
    await list.addColumn("udp.srcport");
    await rpc.request("removeColumn", { key: "%t" });
    await rpc.request("applyColumnsToProfile", undefined);
    // The pane's layout is persisted: profile columns minus the removal,
    // plus the addition as a custom column.
    expect(personalConfigDirectory).toHaveBeenCalledWith("tshark");
    expect(preferencesFilePath).toHaveBeenCalledWith(
      "/home/user/.config/wireshark",
      "",
    );
    expect(writeColumnPreferences).toHaveBeenCalledWith(
      "/home/user/.config/wireshark/preferences",
      [
        { title: "Number", format: "%m" },
        { title: "Source", format: "%s" },
        { title: "udp.srcport", format: "%Cus:udp.srcport:0:R" },
      ],
    );
    // The session restarted so sharkd reads the written preferences, the
    // webview was told to reload, and the pane dropped its overrides.
    expect(session.reset).toHaveBeenCalledOnce();
    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ method: "columnsChanged" }),
    );
    expect(await rpc.request("init", undefined)).toMatchObject({
      columns: profileColumns,
      hiddenColumns: 0,
    });
  });

  it("writes renamed titles to the profile on apply", async () => {
    const { rpc, session } = editor();
    await rpc.request("init", undefined);
    vi.mocked(window.showInputBox).mockResolvedValue("Timestamp");
    await rpc.request("renameColumn", { key: "%t" });
    await rpc.request("applyColumnsToProfile", undefined);
    expect(writeColumnPreferences).toHaveBeenCalledWith(
      "/home/user/.config/wireshark/preferences",
      [
        { title: "Number", format: "%m" },
        { title: "Timestamp", format: "%t" },
        { title: "Source", format: "%s" },
      ],
    );
    // Overrides are dropped after a successful apply.
    expect(session.reset).toHaveBeenCalledOnce();
    expect(await rpc.request("init", undefined)).toMatchObject({
      renamedColumns: 0,
    });
  });

  it("re-applies the active filter after the restart", async () => {
    const { rpc, list, session } = editor();
    await rpc.request("init", undefined);
    await list.addColumn("udp.srcport");
    await rpc.request("applyFilter", { filter: "udp" });
    await rpc.request("applyColumnsToProfile", undefined);
    // Once for the explicit apply, once re-applied after the restart.
    expect(session.filters.validate).toHaveBeenCalledTimes(2);
    expect(session.filters.validate).toHaveBeenCalledWith("udp");
  });

  it("does nothing when the layout is not modified", async () => {
    const { rpc, session } = editor();
    await rpc.request("init", undefined);
    await rpc.request("applyColumnsToProfile", undefined);
    expect(writeColumnPreferences).not.toHaveBeenCalled();
    expect(session.reset).not.toHaveBeenCalled();
  });

  it("reports write failures and keeps the pane's overrides", async () => {
    vi.mocked(writeColumnPreferences).mockRejectedValueOnce(
      new Error("disk full"),
    );
    const { rpc, list, session } = editor();
    await rpc.request("init", undefined);
    await list.addColumn("udp.srcport");
    await rpc.request("applyColumnsToProfile", undefined);
    expect(window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("disk full"),
    );
    expect(session.reset).not.toHaveBeenCalled();
    expect(await rpc.request("init", undefined)).toMatchObject({
      columns: [
        ...profileColumns,
        {
          key: "udp.srcport",
          header: "udp.srcport",
          kind: "temporary",
          filterable: true,
        },
      ],
    });
  });
});

describe("column order", () => {
  beforeEach(() => {
    vi.mocked(personalConfigDirectory).mockResolvedValue(
      "/home/user/.config/wireshark",
    );
    vi.mocked(preferencesFilePath).mockImplementation((directory, profile) =>
      profile
        ? `${directory}/profiles/${profile}/preferences`
        : `${directory}/preferences`,
    );
    vi.mocked(writeColumnPreferences).mockResolvedValue(
      "/home/user/.config/wireshark/preferences",
    );
  });

  it("stores the reported arrangement and returns it on the next init", async () => {
    const { rpc, panel } = editor();
    await rpc.request("init", undefined);
    await rpc.request("orderColumns", { keys: ["%s", "%m", "%t"] });
    // No remount notify: the grid already shows the order.
    expect(panel.webview.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: "columnsChanged" }),
    );
    expect(await rpc.request("init", undefined)).toMatchObject({
      columnOrder: ["%s", "%m", "%t"],
    });
  });

  it("rejects invalid orders", async () => {
    const { rpc } = editor();
    await rpc.request("init", undefined);
    await expect(
      rpc.request("orderColumns", {
        keys: "nope" as unknown as string[],
      }),
    ).rejects.toThrow("Invalid column order");
  });

  it("reset clears the arrangement", async () => {
    const { rpc } = editor();
    await rpc.request("init", undefined);
    await rpc.request("orderColumns", { keys: ["%s", "%m", "%t"] });
    await rpc.request("resetColumns", undefined);
    expect(await rpc.request("init", undefined)).toMatchObject({
      columnOrder: null,
    });
  });

  it("removing a column drops it from the arrangement", async () => {
    const { rpc } = editor();
    await rpc.request("init", undefined);
    await rpc.request("orderColumns", { keys: ["%s", "%m", "%t"] });
    await rpc.request("removeColumn", { key: "%m" });
    expect(await rpc.request("init", undefined)).toMatchObject({
      columnOrder: ["%s", "%t"],
    });
  });

  it("applies the arranged order to the profile", async () => {
    const { rpc, list } = editor();
    await rpc.request("init", undefined);
    await list.addColumn("udp.srcport");
    await rpc.request("orderColumns", {
      keys: ["udp.srcport", "%m", "%t", "%s"],
    });
    await rpc.request("applyColumnsToProfile", undefined);
    expect(writeColumnPreferences).toHaveBeenCalledWith(
      "/home/user/.config/wireshark/preferences",
      [
        { title: "udp.srcport", format: "%Cus:udp.srcport:0:R" },
        { title: "Number", format: "%m" },
        { title: "Time", format: "%t" },
        { title: "Source", format: "%s" },
      ],
    );
    expect(await rpc.request("init", undefined)).toMatchObject({
      columnOrder: null,
    });
  });

  it("applies an order-only change", async () => {
    const { rpc } = editor();
    await rpc.request("init", undefined);
    await rpc.request("orderColumns", { keys: ["%t", "%m", "%s"] });
    await rpc.request("applyColumnsToProfile", undefined);
    expect(writeColumnPreferences).toHaveBeenCalledWith(
      "/home/user/.config/wireshark/preferences",
      [
        { title: "Time", format: "%t" },
        { title: "Number", format: "%m" },
        { title: "Source", format: "%s" },
      ],
    );
  });
});
