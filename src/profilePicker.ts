import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import * as vscode from "vscode";

/** A Wireshark configuration profile discovered on this machine. */
export interface ProfileEntry {
  /** Value stored for a profile; "" selects Wireshark's default profile. */
  value: string;
  /** Label shown in the picker. */
  label: string;
  type: "default" | "personal" | "global";
}

export interface ListProfilesOptions {
  execFile?: ExecFile;
  readdir?: typeof readdir;
  timeout?: number;
  maxBuffer?: number;
}

export interface SelectProfileOptions {
  listProfiles?: (tsharkPath: string) => Promise<ProfileEntry[]>;
}

/** Context of the capture the picker is opened for. */
export interface ProfilePickerContext {
  /** Profile currently effective for the active capture. */
  current: string;
}

interface ExecOptions {
  timeout: number;
  maxBuffer: number;
  windowsHide: boolean;
}

type ExecFile = (
  file: string,
  args: string[],
  options: ExecOptions,
) => Promise<string>;

const DEFAULT_PROFILE: ProfileEntry = {
  value: "",
  label: "Default",
  type: "default",
};

/** Default first, then alphabetical; duplicate rows removed. */
function sortEntries(entries: ProfileEntry[]): ProfileEntry[] {
  const seen = new Set<string>();
  const unique = entries.filter((entry) => {
    const key = `${entry.type}:${entry.value}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
  const rest = unique
    .filter((entry) => entry.type !== "default")
    .sort((a, b) => a.label.localeCompare(b.label));
  return [
    unique.find((entry) => entry.type === "default") ?? DEFAULT_PROFILE,
    ...rest,
  ];
}

/**
 * Parse `tshark -G profiles` output: tab-delimited rows of profile name and
 * type (personal, global, default). The default profile maps to the empty
 * value, matching how sharkd is launched. Malformed rows are skipped.
 */
export function parseProfiles(output: string): ProfileEntry[] {
  const entries: ProfileEntry[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    const fields = line.split("\t");
    if (fields.length < 2) {
      continue;
    }
    const name = fields[0].trim();
    const type = fields[1].trim().toLowerCase();
    if (!name) {
      continue;
    }
    if (type === "default") {
      entries.push({ ...DEFAULT_PROFILE });
    } else if (type === "personal" || type === "global") {
      entries.push({ value: name, label: name, type });
    }
  }
  return sortEntries(entries);
}

/**
 * Extract the personal configuration folder from `tshark -G folders` output
 * (tab-delimited rows of a padded label and a path). Used to locate the
 * profiles directory on Wireshark versions without a profiles report.
 */
export function parseFolders(output: string): string | undefined {
  for (const line of output.split(/\r?\n/)) {
    const fields = line.split("\t");
    if (fields.length < 2) {
      continue;
    }
    const label = fields[0].trim().replace(/:$/, "").toLowerCase();
    if (label === "personal configuration") {
      const directory = fields[1].trim();
      if (directory) {
        return directory;
      }
    }
  }
  return undefined;
}

/**
 * List profile names by scanning a profiles directory. Nested profiles are
 * subdirectories and keep their relative path as the name. A directory named
 * Default is skipped: Wireshark reserves that name for the default profile.
 */
export async function scanProfiles(
  profilesDirectory: string,
  readDirectory: typeof readdir = readdir,
): Promise<string[]> {
  const names: string[] = [];
  const walk = async (directory: string, prefix: string): Promise<void> => {
    const entries = await readDirectory(directory, {
      withFileTypes: true,
    }).catch(() => []);
    for (const entry of entries) {
      // Wireshark reserves the name Default for the default profile.
      if (!entry.isDirectory() || entry.name.toLowerCase() === "default") {
        continue;
      }
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      names.push(name);
      await walk(join(directory, entry.name), name);
    }
  };
  await walk(profilesDirectory, "");
  return names;
}

const execFileAsync: ExecFile = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { ...options, encoding: "utf8" }, (error, stdout) => {
      if (error) {
        reject(error);
      } else {
        resolve(stdout);
      }
    });
  });

/**
 * Discover Wireshark profiles with the configured tshark. Newer versions
 * report profiles directly; older ones fall back to scanning the personal
 * profiles directory reported by `tshark -G folders`.
 */
export async function listProfiles(
  tsharkPath: string,
  options: ListProfilesOptions = {},
): Promise<ProfileEntry[]> {
  const exec = options.execFile ?? execFileAsync;
  const run = (args: string[]) =>
    exec(tsharkPath, args, {
      timeout: options.timeout ?? 5000,
      maxBuffer: options.maxBuffer ?? 64 * 1024,
      windowsHide: true,
    });
  try {
    return parseProfiles(await run(["-G", "profiles"]));
  } catch (profilesError) {
    try {
      const personalDirectory = parseFolders(await run(["-G", "folders"]));
      if (!personalDirectory) {
        throw new Error("No personal configuration folder reported");
      }
      const names = await scanProfiles(
        join(personalDirectory, "profiles"),
        options.readdir,
      );
      return sortEntries(
        names.map((name) => ({
          value: name,
          label: name,
          type: "personal" as const,
        })),
      );
    } catch {
      const detail =
        profilesError instanceof Error
          ? profilesError.message
          : String(profilesError);
      const code = (profilesError as NodeJS.ErrnoException).code;
      throw new Error(
        code === "ENOENT"
          ? `Wireshark's tshark executable was not found at "${tsharkPath}".`
          : `Could not discover Wireshark profiles with "${tsharkPath}": ${detail}`,
        { cause: profilesError },
      );
    }
  }
}

interface ProfilePickItem extends vscode.QuickPickItem {
  value: string;
}

/**
 * Show the profile picker for one capture and resolve with the chosen value
 * ("" for Wireshark's default profile) or undefined when cancelled.
 *
 * Accepting an item applies it to the active capture only. The star button
 * on an item instead changes the default profile (`crumbs.profile`), moves
 * the star, and keeps the picker open.
 */
export async function selectProfile(
  uri: vscode.Uri | undefined,
  context: ProfilePickerContext,
  options: SelectProfileOptions = {},
): Promise<string | undefined> {
  const config = vscode.workspace.getConfiguration("crumbs", uri);
  const tsharkPath = config.get<string>("tshark", "tshark").trim() || "tshark";
  let defaultProfile = config.get<string>("profile", "");
  let profiles: ProfileEntry[];
  try {
    profiles = await (options.listProfiles ?? listProfiles)(tsharkPath);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const action = await vscode.window.showErrorMessage(
      `Crumbs couldn’t list Wireshark profiles. ${detail}`,
      "Open settings",
    );
    if (action) {
      await vscode.commands.executeCommand(
        "workbench.action.openSettings",
        "crumbs.profile",
      );
    }
    return undefined;
  }
  const buildItems = (): ProfilePickItem[] => {
    // Global profiles need --global-profile, which sharkd does not pass.
    const items = profiles
      .filter((profile) => profile.type !== "global")
      .map((profile) => {
        const marks: string[] = [];
        if (profile.value === defaultProfile) {
          marks.push("$(star) default");
        }
        if (profile.value === context.current) {
          marks.push("current");
        }
        const isDefault = profile.value === defaultProfile;
        return {
          label: profile.label,
          description: marks.join(" · ") || undefined,
          buttons: [
            {
              iconPath: new vscode.ThemeIcon(
                isDefault ? "star-full" : "star-empty",
              ),
              tooltip: isDefault ? "Default profile" : "Set as default",
            },
          ],
          value: profile.value,
        };
      });
    if (
      context.current &&
      !items.some((item) => item.value === context.current)
    ) {
      // Keep a stale profile visible so it can be replaced.
      items.push({
        label: context.current,
        description: "current (not found on this machine)",
        buttons: [
          {
            iconPath: new vscode.ThemeIcon("star-empty"),
            tooltip: "Set as default",
          },
        ],
        value: context.current,
      });
    }
    return items;
  };
  return new Promise((resolve) => {
    const quickPick = vscode.window.createQuickPick<ProfilePickItem>();
    let settled = false;
    const finish = (value: string | undefined) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    quickPick.title = "Select Wireshark profile";
    quickPick.placeholder =
      "Applies to this capture · star sets the default for all captures";
    quickPick.items = buildItems();
    const current = quickPick.items.find(
      (item) => item.value === context.current,
    );
    if (current) {
      quickPick.activeItems = [current];
    }
    quickPick.onDidTriggerItemButton(async (event) => {
      const value = event.item.value;
      if (value === defaultProfile) {
        return;
      }
      defaultProfile = value;
      await config.update("profile", value, vscode.ConfigurationTarget.Global);
      // Move the star without closing the picker or selecting the item.
      quickPick.items = buildItems();
    });
    quickPick.onDidAccept(() => {
      finish(quickPick.selectedItems[0]?.value);
      quickPick.hide();
    });
    quickPick.onDidHide(() => {
      finish(undefined);
      quickPick.dispose();
    });
    quickPick.show();
  });
}
