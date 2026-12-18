import * as vscode from "vscode";
import CaptureSession from "./captureSession";
import FrameList from "./frameList";
import PcapDocument from "./pcapDocument";
import type { FrameSelection } from "./frameSelection";
import { FilterHistory } from "./filterHistory";

export default class FrameListProvider
  implements vscode.CustomReadonlyEditorProvider
{
  #context: vscode.ExtensionContext;
  #documents = new Set<PcapDocument>();
  #lists = new Set<FrameList>();
  #history: FilterHistory;

  constructor(
    context: vscode.ExtensionContext,
    private readonly selection: FrameSelection,
    private readonly log: (message: string) => void,
  ) {
    this.#context = context;
    this.#history = new FilterHistory(context.globalState);

    this.#context.subscriptions.push(
      this.#history,
      new vscode.Disposable(() => {
        for (const document of this.#documents) {
          document.dispose();
        }
      }),
      vscode.window.registerCustomEditorProvider("crumbsFrameList", this, {
        webviewOptions: { retainContextWhenHidden: true },
        supportsMultipleEditorsPerDocument: true,
      }),
    );
  }

  openCustomDocument(
    uri: vscode.Uri,
    _openContext: vscode.CustomDocumentOpenContext,
    _token: vscode.CancellationToken,
  ): PcapDocument {
    const document = new PcapDocument(uri, () => {
      this.#documents.delete(document);
    });
    this.#documents.add(document);
    return document;
  }

  resolveCustomEditor(
    document: PcapDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken,
  ): void {
    // Each pane gets its own session so split panes stay independent.
    const session = new CaptureSession(document.uri, this.log);
    const list = new FrameList(
      session,
      webviewPanel,
      this.#context,
      this.selection,
      this.#history,
      () => this.#lists.delete(list),
    );
    this.#lists.add(list);
  }

  /** Open the profile picker for the capture in the active editor, if any. */
  async selectActiveProfile(): Promise<void> {
    for (const list of this.#lists) {
      if (list.isActive) {
        await list.chooseProfile();
        return;
      }
    }
    void vscode.window.showInformationMessage(
      "Open a capture to choose a Wireshark profile for it.",
    );
  }
}
