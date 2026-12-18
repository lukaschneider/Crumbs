import { describe, expect, it, vi } from "vitest";
import {
  ConfigurationTarget,
  type QuickPick,
  configuration,
  updateConfiguration,
  window,
} from "./vscode";
import {
  listProfiles,
  parseFolders,
  parseProfiles,
  scanProfiles,
  selectProfile,
} from "../src/profilePicker";

interface TestItem {
  label: string;
  value: string;
  description?: string;
  buttons?: { tooltip?: string }[];
}

describe("parseProfiles", () => {
  it("sorts Default first and profiles alphabetically, even with CRLF", () => {
    expect(
      parseProfiles(
        "zeta\tpersonal\r\nDefault\tdefault\r\nAlpha\tpersonal\r\n",
      ),
    ).toEqual([
      { value: "", label: "Default", type: "default" },
      { value: "Alpha", label: "Alpha", type: "personal" },
      { value: "zeta", label: "zeta", type: "personal" },
    ]);
  });
  it("preserves spaces and nested profile names", () => {
    expect(
      parseProfiles("Customers/ACME\tpersonal\nMy Profile\tpersonal\n"),
    ).toEqual([
      { value: "", label: "Default", type: "default" },
      {
        value: "Customers/ACME",
        label: "Customers/ACME",
        type: "personal",
      },
      { value: "My Profile", label: "My Profile", type: "personal" },
    ]);
  });
  it("skips malformed rows and synthesizes a missing Default", () => {
    expect(
      parseProfiles(
        [
          "no tabs here",
          "\tpersonal",
          "Ghost\tunknown",
          "Real\tpersonal",
          "Real\tpersonal",
          "",
        ].join("\n"),
      ),
    ).toEqual([
      { value: "", label: "Default", type: "default" },
      { value: "Real", label: "Real", type: "personal" },
    ]);
  });
  it("keeps global profiles parseable for callers to filter", () => {
    expect(parseProfiles("Shared\tglobal\n")).toEqual([
      { value: "", label: "Default", type: "default" },
      { value: "Shared", label: "Shared", type: "global" },
    ]);
  });
});

describe("parseFolders", () => {
  it("extracts the personal configuration folder from padded labels", () => {
    expect(
      parseFolders(
        "Temp:               \t/tmp\r\nPersonal configuration:\t/home/user/.config/wireshark\r\nGlobal configuration:\t/usr/share/wireshark\r\n",
      ),
    ).toBe("/home/user/.config/wireshark");
  });
  it("returns undefined when the folder is not reported", () => {
    expect(parseFolders("Temp:\t/tmp\n")).toBeUndefined();
    expect(parseFolders("no tabs\n")).toBeUndefined();
  });
});

describe("scanProfiles", () => {
  const dirent = (name: string, directory = true) =>
    ({
      name,
      isDirectory: () => directory,
    }) as unknown as import("node:fs").Dirent;
  it("lists nested directories as nested profile names and skips files", async () => {
    const reads: Record<string, import("node:fs").Dirent[]> = {
      "/profiles": [
        dirent("Classic"),
        dirent("Customers"),
        dirent("recent", false),
      ],
      "/profiles/Classic": [dirent("preferences", false)],
      "/profiles/Customers": [dirent("ACME")],
      "/profiles/Customers/ACME": [],
    };
    const readDirectory = vi.fn(
      async (path: string) => reads[path] ?? [],
    ) as unknown as typeof import("node:fs/promises").readdir;
    expect(await scanProfiles("/profiles", readDirectory)).toEqual([
      "Classic",
      "Customers",
      "Customers/ACME",
    ]);
  });
  it("skips a Default directory and tolerates unreadable folders", async () => {
    const readDirectory = vi.fn(async (path: string) => {
      if (path === "/profiles") {
        return [dirent("Default"), dirent("Classic")];
      }
      throw new Error("EACCES");
    }) as unknown as typeof import("node:fs/promises").readdir;
    expect(await scanProfiles("/profiles", readDirectory)).toEqual(["Classic"]);
    expect(await scanProfiles("/missing", readDirectory)).toEqual([]);
  });
});

describe("listProfiles", () => {
  it("uses the profiles report of newer tshark versions", async () => {
    const execFile = vi.fn(async (_file: string, args: string[]) => {
      expect(args).toEqual(["-G", "profiles"]);
      return "Default\tdefault\nClassic\tpersonal\n";
    });
    const profiles = await listProfiles("/opt/wireshark/tshark", { execFile });
    expect(execFile).toHaveBeenCalledWith(
      "/opt/wireshark/tshark",
      ["-G", "profiles"],
      expect.objectContaining({ timeout: 5000, windowsHide: true }),
    );
    expect(profiles).toEqual([
      { value: "", label: "Default", type: "default" },
      { value: "Classic", label: "Classic", type: "personal" },
    ]);
  });
  it("falls back to scanning the personal profiles folder on older versions", async () => {
    const execFile = vi.fn(async (_file: string, args: string[]) => {
      if (args[1] === "profiles") {
        throw new Error('Invalid "profiles" option for -G flag');
      }
      return "Personal configuration:\t/home/user/.config/wireshark\n";
    });
    const readDirectory = vi.fn(async (path: string) =>
      path === "/home/user/.config/wireshark/profiles"
        ? [
            { name: "Classic", isDirectory: () => true },
            { name: "Default2", isDirectory: () => true },
          ]
        : [],
    ) as unknown as typeof import("node:fs/promises").readdir;
    const profiles = await listProfiles("tshark", {
      execFile,
      readdir: readDirectory,
    });
    expect(execFile).toHaveBeenNthCalledWith(
      2,
      "tshark",
      ["-G", "folders"],
      expect.anything(),
    );
    expect(readDirectory).toHaveBeenCalledWith(
      "/home/user/.config/wireshark/profiles",
      { withFileTypes: true },
    );
    expect(profiles).toEqual([
      { value: "", label: "Default", type: "default" },
      { value: "Classic", label: "Classic", type: "personal" },
      { value: "Default2", label: "Default2", type: "personal" },
    ]);
  });
  it("reports a missing tshark clearly", async () => {
    const execFile = vi.fn(async () => {
      throw Object.assign(new Error("spawn tshark ENOENT"), {
        code: "ENOENT",
      });
    });
    await expect(listProfiles("/missing/tshark", { execFile })).rejects.toThrow(
      'tshark executable was not found at "/missing/tshark"',
    );
  });
  it("combines diagnostics when every discovery attempt fails", async () => {
    const execFile = vi.fn(async () => {
      throw new Error("exit code 1");
    });
    await expect(listProfiles("tshark", { execFile })).rejects.toThrow(
      /Could not discover Wireshark profiles.*exit code 1/,
    );
  });
});

describe("selectProfile", () => {
  const profiles = [
    { value: "", label: "Default", type: "default" as const },
    { value: "Classic", label: "Classic", type: "personal" as const },
    { value: "Shared", label: "Shared", type: "global" as const },
  ];
  const open = async (current: string) => {
    const promise = selectProfile(
      undefined,
      { current },
      { listProfiles: async () => profiles },
    );
    await vi.waitFor(() => expect(window.createQuickPick).toHaveBeenCalled());
    const quickPick = window.createQuickPick.mock.results[0]
      .value as QuickPick<TestItem>;
    return { promise, quickPick };
  };
  it("resolves with the accepted value for the active capture only", async () => {
    const { promise, quickPick } = await open("");
    quickPick.accept(quickPick.items.find((item) => item.value === "Classic"));
    await expect(promise).resolves.toBe("Classic");
    // Accepting must not change the default profile setting.
    expect(updateConfiguration).not.toHaveBeenCalled();
  });
  it("resolves with an empty value when Default is accepted", async () => {
    const { promise, quickPick } = await open("Classic");
    quickPick.accept(quickPick.items.find((item) => item.value === ""));
    await expect(promise).resolves.toBe("");
    expect(updateConfiguration).not.toHaveBeenCalled();
  });
  it("resolves undefined when cancelled without touching settings", async () => {
    const { promise, quickPick } = await open("");
    quickPick.hide();
    await expect(promise).resolves.toBeUndefined();
    expect(updateConfiguration).not.toHaveBeenCalled();
  });
  it("marks the default and the current profile and omits global ones", async () => {
    configuration["crumbs.profile"] = "Classic";
    try {
      const { quickPick } = await open("Classic");
      const items = quickPick.items;
      expect(items.map((item) => item.value)).toEqual(["", "Classic"]);
      expect(items[0].description).toBeUndefined();
      expect(items[1].description).toBe("$(star) default · current");
      expect(items[1].buttons?.[0].tooltip).toBe("Default profile");
      expect(items[0].buttons?.[0].tooltip).toBe("Set as default");
    } finally {
      delete configuration["crumbs.profile"];
    }
  });
  it("keeps a stale current profile visible so it can be replaced", async () => {
    const { quickPick } = await open("Gone");
    expect(quickPick.items.at(-1)).toMatchObject({
      label: "Gone",
      value: "Gone",
      description: "current (not found on this machine)",
    });
  });
  it("moves the star to the default set via the item button and stays open", async () => {
    const { promise, quickPick } = await open("");
    const classic = quickPick.items.find((item) => item.value === "Classic");
    quickPick.triggerButton(classic as TestItem);
    await vi.waitFor(() =>
      expect(updateConfiguration).toHaveBeenCalledWith(
        "profile",
        "Classic",
        ConfigurationTarget.Global,
      ),
    );
    await vi.waitFor(() =>
      expect(
        quickPick.items.find((item) => item.value === "Classic")?.description,
      ).toBe("$(star) default"),
    );
    // The star moved; the Default item keeps only its "current" mark.
    expect(quickPick.items.find((item) => item.value === "")?.description).toBe(
      "current",
    );
    // The picker is still open: accepting now applies to the capture.
    quickPick.accept(quickPick.items.find((item) => item.value === "Classic"));
    await expect(promise).resolves.toBe("Classic");
    expect(updateConfiguration).toHaveBeenCalledTimes(1);
  });
  it("ignores the star button on the already default profile", async () => {
    const { promise, quickPick } = await open("");
    quickPick.triggerButton(
      quickPick.items.find((item) => item.value === "") as TestItem,
    );
    await Promise.resolve();
    expect(updateConfiguration).not.toHaveBeenCalled();
    quickPick.hide();
    await expect(promise).resolves.toBeUndefined();
  });
  it("offers settings when no profiles can be discovered", async () => {
    const result = await selectProfile(
      undefined,
      { current: "" },
      {
        listProfiles: async () => {
          throw new Error("tshark missing");
        },
      },
    );
    expect(result).toBeUndefined();
    expect(window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("tshark missing"),
      "Open settings",
    );
    expect(window.createQuickPick).not.toHaveBeenCalled();
    expect(updateConfiguration).not.toHaveBeenCalled();
  });
  it("uses the configured tshark path for discovery", async () => {
    configuration["crumbs.tshark"] = "/opt/wireshark/tshark";
    try {
      const listProfiles = vi.fn(async () => profiles);
      const promise = selectProfile(
        undefined,
        { current: "" },
        { listProfiles },
      );
      await vi.waitFor(() => expect(window.createQuickPick).toHaveBeenCalled());
      expect(listProfiles).toHaveBeenCalledWith("/opt/wireshark/tshark");
      const quickPick = window.createQuickPick.mock.results[0]
        .value as QuickPick<TestItem>;
      quickPick.hide();
      await expect(promise).resolves.toBeUndefined();
    } finally {
      delete configuration["crumbs.tshark"];
    }
  });
});
