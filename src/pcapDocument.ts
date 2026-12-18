import * as vscode from "vscode";

let openDocumentCount = 0;

/**
 * VS Code-facing custom document for a capture file. The sharkd session lives
 * in a per-pane CaptureSession, so split panes of the same file stay
 * independent; this document only tracks the file lifecycle.
 */
export default class PcapDocument implements vscode.CustomDocument {
  #disposed = false;

  constructor(
    readonly uri: vscode.Uri,
    private readonly onDispose?: () => void,
  ) {
    openDocumentCount++;
    this.#updateOpenDocumentCount();
  }

  dispose() {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    openDocumentCount--;
    this.#updateOpenDocumentCount();
    this.onDispose?.();
  }

  #updateOpenDocumentCount() {
    void vscode.commands.executeCommand(
      "setContext",
      "openDocumentCount",
      openDocumentCount,
    );
  }
}
