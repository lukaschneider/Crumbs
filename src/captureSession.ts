import { inspect } from "node:util";
import * as vscode from "vscode";
import { CaptureFilters } from "./captureFilters";
import { Sharkd, type SharkdClient } from "./sharkd";
import { resolveSharkdPath } from "./sharkdPath";
import type {
  AnalyseResponse,
  InfoResponse,
  StatusResponse,
} from "./types/sharkd";

/**
 * One sharkd session per editor pane. Panes of the same file keep independent
 * sessions, loads, filters, and profile choices; only the filter history and
 * the frame selection are shared.
 */
export default class CaptureSession {
  readonly filters = new CaptureFilters(() => this.load());
  sharkd: Sharkd;
  #disposed = false;
  #profileOverride?: string;
  #loaded?: Promise<{
    client: SharkdClient;
    analyse: AnalyseResponse;
    info: InfoResponse;
    status: StatusResponse;
  }>;

  constructor(
    readonly uri: vscode.Uri,
    private readonly log?: (message: string) => void,
  ) {
    this.sharkd = this.#createSharkd();
  }

  load() {
    if (this.#disposed) {
      return Promise.reject(new Error("Capture is closed"));
    }
    if (!this.#loaded) {
      const loading = this.#load().catch((error) => {
        if (this.#loaded === loading) {
          this.#loaded = undefined;
        }
        throw error;
      });
      this.#loaded = loading;
    }
    return this.#loaded;
  }

  reset() {
    if (this.#disposed) {
      throw new Error("Capture is closed");
    }
    this.sharkd.stop();
    this.sharkd = this.#createSharkd();
    this.#loaded = undefined;
  }

  /**
   * Profile effective for this pane: the per-pane choice from the profile
   * picker, or the configured default (`crumbs.profile`) when none was made.
   */
  get profile(): string {
    return (
      this.#profileOverride ??
      vscode.workspace
        .getConfiguration("crumbs", this.uri)
        .get<string>("profile", "")
    );
  }

  /** Set the per-pane profile; undefined reverts to the configured default. */
  setProfile(profile: string | undefined) {
    this.#profileOverride = profile;
  }

  reportError(error: unknown) {
    this.log?.(
      `[${new Date().toISOString()}] ${this.uri.fsPath}: ${inspect(error, { depth: null, maxStringLength: null, maxArrayLength: null })}`,
    );
  }

  dispose() {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.sharkd.stop();
  }

  #createSharkd() {
    const config = vscode.workspace.getConfiguration("crumbs", this.uri);
    return new Sharkd(
      // Keep in sync with the profile getter above.
      this.#profileOverride ?? config.get<string>("profile", ""),
      resolveSharkdPath(config.get<string>("sharkd")),
      { log: this.log, capturePath: this.uri.fsPath },
    );
  }

  async #load() {
    const client = await this.sharkd.getClient();
    await client.request("load", { file: this.uri.fsPath });
    const [analyse, info, status] = await Promise.all([
      client.request("analyse"),
      client.request("info"),
      client.request("status"),
    ]);
    return { client, analyse, info, status };
  }
}
