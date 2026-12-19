import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  columnFormatValue,
  personalConfigDirectory,
  preferencesFilePath,
  renderColumnPreferences,
  writeColumnPreferences,
} from "../src/profilePreferences";

const entries = [
  { title: "No.", format: "%m" },
  { title: "Port", format: "%Cus:udp.srcport:0:R" },
];
const value = '"No.", "%m", "Port", "%Cus:udp.srcport:0:R"';

describe("preferencesFilePath", () => {
  it("maps the default profile to the configuration folder root", () => {
    expect(preferencesFilePath("/config", "")).toBe("/config/preferences");
  });

  it("maps named and nested profiles into profiles/", () => {
    expect(preferencesFilePath("/config", "Classic")).toBe(
      "/config/profiles/Classic/preferences",
    );
    expect(preferencesFilePath("/config", "a/b")).toBe(
      "/config/profiles/a/b/preferences",
    );
  });
});

describe("columnFormatValue", () => {
  it("joins title/format pairs", () => {
    expect(
      columnFormatValue([
        { title: "No.", format: "%m" },
        { title: "Time", format: "%t" },
      ]),
    ).toBe('"No.", "%m", "Time", "%t"');
  });

  it("escapes quotes and backslashes", () => {
    expect(columnFormatValue([{ title: 'a "b" \\ c', format: "%m" }])).toBe(
      '"a \\"b\\" \\\\ c", "%m"',
    );
  });
});

describe("renderColumnPreferences", () => {
  it("writes the section header for empty content", () => {
    const result = renderColumnPreferences("", entries);
    expect(result).toContain("####### User Interface: Columns ########");
    expect(result).toContain(`gui.column.format: ${value}`);
  });

  it("replaces a single-line format value", () => {
    const content =
      'gui.column.format: "No.", "%m", "Count", "%m"\ngui.layout_type: 3\n';
    const result = renderColumnPreferences(content, entries);
    expect(result).toContain(`gui.column.format: ${value}\n`);
    expect(result).toContain("gui.layout_type: 3");
    expect(result).not.toContain('"Count"');
  });

  it("drops tab-indented continuation lines of the old value", () => {
    const content =
      'gui.column.format:\n\t"No.", "%m",\n\t"Time", "%t"\n\ngui.layout_type: 3\n';
    const result = renderColumnPreferences(content, entries);
    expect(result).toContain(`gui.column.format: ${value}\n`);
    expect(result).not.toContain('\t"Time"');
    expect(result).toContain("gui.layout_type: 3");
  });

  it("empties the hidden-column preferences with their continuations", () => {
    const content =
      'gui.column.hide: 3\n\t4\ngui.column.hidden: "%t"\ngui.column.format: "No.", "%m"\n';
    const result = renderColumnPreferences(content, entries);
    expect(result).toContain("gui.column.hide:\n");
    expect(result).toContain("gui.column.hidden:\n");
    expect(result).not.toContain("\t4");
    expect(result).not.toContain('"%t"');
  });

  it("appends the format when only a commented default exists", () => {
    const content =
      '#gui.column.format: \n#\t"No.", "%m",\n\ngui.layout_type: 3\n';
    const result = renderColumnPreferences(content, entries);
    expect(result).toContain(`gui.column.format: ${value}`);
    // The commented example stays untouched.
    expect(result).toContain('#\t"No.", "%m",');
  });

  it("preserves CRLF line endings", () => {
    const result = renderColumnPreferences("gui.layout_type: 3\r\n", entries);
    expect(result).toContain("\r\n");
    expect(result).not.toMatch(/[^\r]\n/);
  });
});

describe("personalConfigDirectory", () => {
  it("parses the personal configuration folder from tshark -G folders", async () => {
    const exec = vi.fn(
      async () =>
        "Temp:\t/tmp\r\nPersonal configuration:\t/home/user/.config/wireshark\r\n",
    );
    await expect(personalConfigDirectory("tshark", exec)).resolves.toBe(
      "/home/user/.config/wireshark",
    );
    expect(exec).toHaveBeenCalledWith(
      "tshark",
      ["-G", "folders"],
      expect.objectContaining({ timeout: 5000 }),
    );
  });

  it("throws when no personal folder is reported", async () => {
    const exec = vi.fn(
      async () => "Global configuration:\t/usr/share/wireshark\n",
    );
    await expect(personalConfigDirectory("tshark", exec)).rejects.toThrow(
      "No personal configuration folder",
    );
  });
});

describe("writeColumnPreferences", () => {
  it("creates a missing preferences file including the profile directory", async () => {
    const dir = await mkdtemp(join(tmpdir(), "crumbs-prefs-"));
    try {
      const file = join(dir, "profiles", "Test", "preferences");
      await writeColumnPreferences(file, entries);
      const content = await readFile(file, "utf8");
      expect(content).toContain(`gui.column.format: ${value}`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("preserves unrelated preferences when rewriting", async () => {
    const dir = await mkdtemp(join(tmpdir(), "crumbs-prefs-"));
    try {
      const file = join(dir, "preferences");
      await writeFile(
        file,
        'gui.layout_type: 3\ngui.column.format: "No.", "%m"\ngui.column.hide: 2\n',
      );
      await writeColumnPreferences(file, entries);
      const content = await readFile(file, "utf8");
      expect(content).toContain("gui.layout_type: 3");
      expect(content).toContain(`gui.column.format: ${value}`);
      expect(content).toContain("gui.column.hide:\n");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("propagates read errors other than a missing file", async () => {
    const read = vi.fn(async () => {
      throw Object.assign(new Error("denied"), { code: "EACCES" });
    });
    await expect(
      writeColumnPreferences("/x/preferences", entries, read, vi.fn()),
    ).rejects.toThrow("denied");
  });
});
