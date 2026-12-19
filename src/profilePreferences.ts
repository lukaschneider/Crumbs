import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** One column of a Wireshark profile: its title and format string. */
export interface ProfileColumnEntry {
  title: string;
  format: string;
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
 * Extract the personal configuration folder from `tshark -G folders` output
 * (tab-delimited rows of a padded label and a path).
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
 * The personal configuration folder reported by `tshark -G folders`. This
 * respects WIRESHARK_CONFIG_DIR, so it always agrees with the folder sharkd
 * reads the profile from.
 */
export async function personalConfigDirectory(
  tsharkPath: string,
  exec: ExecFile = execFileAsync,
): Promise<string> {
  const output = await exec(tsharkPath, ["-G", "folders"], {
    timeout: 5000,
    maxBuffer: 64 * 1024,
    windowsHide: true,
  });
  const directory = parseFolders(output);
  if (!directory) {
    throw new Error("No personal configuration folder reported");
  }
  return directory;
}

/**
 * The preferences file of a profile. The default profile ("") lives directly
 * in the configuration folder; named profiles (possibly nested) live in
 * profiles/<name>/preferences.
 */
export function preferencesFilePath(directory: string, profile: string) {
  return profile
    ? join(directory, "profiles", profile, "preferences")
    : join(directory, "preferences");
}

/** Quote a preferences file string value. */
function quote(value: string) {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * The gui.column.format value: comma-separated title/format pairs, as
 * Wireshark writes them ("Each pair of strings consists of a column title
 * and its format").
 */
export function columnFormatValue(entries: ProfileColumnEntry[]) {
  return entries
    .map((entry) => `${quote(entry.title)}, ${quote(entry.format)}`)
    .join(", ");
}

const FORMAT_KEY = "gui.column.format";
const HIDDEN_KEYS = ["gui.column.hide", "gui.column.hidden"];

/**
 * Render preferences file content with a new column set. The gui.column.format
 * value is replaced (tab-indented continuation lines are dropped) and the
 * hidden-column preferences are emptied — the applied set contains exactly
 * the visible columns, so no column stays hidden. Everything else in the file
 * is preserved; a missing gui.column.format is appended. Empty content gets
 * the section header Wireshark itself writes.
 */
export function renderColumnPreferences(
  content: string,
  entries: ProfileColumnEntry[],
) {
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const value = columnFormatValue(entries);
  if (!content.trim()) {
    return [
      "####### User Interface: Columns ########",
      "",
      "# Packet list column format",
      "# Each pair of strings consists of a column title and its format",
      `${FORMAT_KEY}: ${value}`,
      "",
    ].join(eol);
  }
  const lines = content.split(/\r?\n/);
  const result: string[] = [];
  const seen = new Set<string>();
  let skipContinuations = false;
  for (const line of lines) {
    if (skipContinuations && line.startsWith("\t")) {
      continue;
    }
    skipContinuations = false;
    const key = [...HIDDEN_KEYS, FORMAT_KEY].find((candidate) =>
      line.startsWith(`${candidate}:`),
    );
    if (key) {
      seen.add(key);
      result.push(key === FORMAT_KEY ? `${key}: ${value}` : `${key}:`);
      skipContinuations = true;
      continue;
    }
    result.push(line);
  }
  if (!seen.has(FORMAT_KEY)) {
    result.push(`${FORMAT_KEY}: ${value}`);
  }
  return result.join(eol);
}

/**
 * Write a profile's column set to its preferences file, creating the file
 * (and profile directory) when missing. Returns the file path written.
 */
export async function writeColumnPreferences(
  file: string,
  entries: ProfileColumnEntry[],
  read: typeof readFile = readFile,
  write: typeof writeFile = writeFile,
) {
  const content = await read(file, "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        return "";
      }
      throw error;
    },
  );
  await mkdir(dirname(file), { recursive: true });
  await write(file, renderColumnPreferences(content, entries), "utf8");
  return file;
}
