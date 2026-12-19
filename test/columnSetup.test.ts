/** biome-ignore-all lint/style/useNamingConvention: Mocks mirror sharkd's snake_case wire format. */
import { describe, expect, it } from "vitest";
import { buildColumns, profileColumnEntries } from "../src/columnSetup";
import type { InfoResponse, StatusResponse } from "../src/types/sharkd";

const info = {
  columns: [
    { name: "Number", format: "%m" },
    { name: "Time", format: "%t" },
    { name: "Info", format: "%i" },
  ],
} as InfoResponse;

const status = {
  frames: 10,
  duration: 0,
  columns: ["No.", "Time", "Info"],
  column_info: [
    { title: "No.", format: "%m", visible: true, display: "R" },
    { title: "Time", format: "%t", visible: true, display: "R" },
    { title: "Info", format: "%i", visible: true, display: "R" },
  ],
} as StatusResponse;

const profileColumns = [
  { key: "%m", header: "No.", kind: "profile", filterable: true },
  { key: "%t", header: "Time", kind: "profile", filterable: true },
  { key: "%i", header: "Info", kind: "profile", filterable: false },
];

describe("buildColumns", () => {
  it("leaves fields empty without overrides so sharkd uses profile defaults", () => {
    expect(buildColumns(info, status, [])).toEqual({
      columns: profileColumns,
      fields: {},
      hidden: 0,
      renamed: 0,
    });
  });

  it("reconstructs profile columns and appends additions as custom fields", () => {
    expect(
      buildColumns(info, status, [
        { title: "udp.srcport", field: "udp.srcport" },
      ]),
    ).toEqual({
      columns: [
        ...profileColumns,
        {
          key: "udp.srcport",
          header: "udp.srcport",
          kind: "temporary",
          filterable: true,
        },
      ],
      fields: { column0: 0, column1: 1, column2: 2, column3: "udp.srcport:0" },
      hidden: 0,
      renamed: 0,
    });
  });

  it("passes custom profile columns through as field:occurrence", () => {
    const customStatus = {
      ...status,
      columns: ["No.", "port"],
      column_info: [
        { title: "No.", format: "%m", visible: true, display: "R" },
        {
          title: "port",
          format: "%Cus:tcp.port:-1",
          visible: true,
          display: "R",
        },
      ],
    } as StatusResponse;
    expect(
      buildColumns(info, customStatus, [
        { title: "dns", field: "dns.qry.name" },
      ]),
    ).toEqual({
      columns: [
        { key: "%m", header: "No.", kind: "profile", filterable: true },
        {
          key: "tcp.port:-1",
          header: "port",
          kind: "profile",
          filterable: true,
        },
        {
          key: "dns.qry.name",
          header: "dns",
          kind: "temporary",
          filterable: true,
        },
      ],
      fields: {
        column0: 0,
        column1: "tcp.port:-1",
        column2: "dns.qry.name:0",
      },
      hidden: 0,
      renamed: 0,
    });
  });

  it("hides removed profile columns and reconstructs the rest", () => {
    expect(buildColumns(info, status, [], ["%t"])).toEqual({
      columns: [profileColumns[0], profileColumns[2]],
      fields: { column0: 0, column1: 2 },
      hidden: 1,
      renamed: 0,
    });
  });

  it("combines removals with additions", () => {
    expect(
      buildColumns(
        info,
        status,
        [{ title: "udp.srcport", field: "udp.srcport" }],
        ["%t"],
      ),
    ).toEqual({
      columns: [
        profileColumns[0],
        profileColumns[2],
        {
          key: "udp.srcport",
          header: "udp.srcport",
          kind: "temporary",
          filterable: true,
        },
      ],
      fields: { column0: 0, column1: 2, column2: "udp.srcport:0" },
      hidden: 1,
      renamed: 0,
    });
  });

  it("ignores removal keys that are not part of the profile", () => {
    expect(buildColumns(info, status, [], ["%zzz"])).toEqual({
      columns: profileColumns,
      fields: { column0: 0, column1: 1, column2: 2 },
      hidden: 0,
      renamed: 0,
    });
  });

  it("gives columns without reported formats no key and keeps defaults", () => {
    const plain = { frames: 10, duration: 0, columns: ["No.", "Time"] };
    expect(buildColumns(info, plain as StatusResponse, [])).toEqual({
      columns: [
        { key: "", header: "No.", kind: "profile", filterable: false },
        { key: "", header: "Time", kind: "profile", filterable: false },
      ],
      fields: {},
      hidden: 0,
      renamed: 0,
    });
  });

  it("rejects unknown profile formats instead of misaligning columns", () => {
    const broken = {
      ...status,
      column_info: [
        { title: "No.", format: "%nope", visible: true, display: "R" },
        { title: "Time", format: "%t", visible: true, display: "R" },
        { title: "Info", format: "%i", visible: true, display: "R" },
      ],
    } as StatusResponse;
    expect(() =>
      buildColumns(info, broken, [{ title: "x", field: "y" }]),
    ).toThrow("Unknown profile column format: %nope");
    expect(() => buildColumns(info, broken, [], ["%t"])).toThrow(
      "Unknown profile column format: %nope",
    );
  });

  it("rejects inconsistent column info instead of misaligning columns", () => {
    const inconsistent = {
      frames: 10,
      duration: 0,
      columns: ["No.", "Time", "Info"],
    } as StatusResponse;
    expect(() =>
      buildColumns(info, inconsistent, [{ title: "x", field: "y" }]),
    ).toThrow("Inconsistent column info");
    expect(() => buildColumns(info, inconsistent, [], ["%t"])).toThrow(
      "Inconsistent column info",
    );
  });

  it("rejects more than 32 columns", () => {
    const added = Array.from({ length: 33 }, (_, index) => ({
      title: `c${index}`,
      field: `f${index}`,
    }));
    expect(() =>
      buildColumns(info, { frames: 10, duration: 0 }, added),
    ).toThrow("at most 32");
  });

  it("applies renames to profile and temporary column headers", () => {
    const renamed = new Map([
      ["%t", "Timestamp"],
      ["udp.srcport", "Source Port"],
    ]);
    expect(
      buildColumns(
        info,
        status,
        [{ title: "udp.srcport", field: "udp.srcport" }],
        [],
        renamed,
      ),
    ).toEqual({
      columns: [
        profileColumns[0],
        { ...profileColumns[1], header: "Timestamp" },
        profileColumns[2],
        {
          key: "udp.srcport",
          header: "Source Port",
          kind: "temporary",
          filterable: true,
        },
      ],
      fields: { column0: 0, column1: 1, column2: 2, column3: "udp.srcport:0" },
      hidden: 0,
      renamed: 2,
    });
  });

  it("counts only renames when no other overrides exist", () => {
    const renamed = new Map([["%m", "Number"]]);
    expect(buildColumns(info, status, [], [], renamed)).toEqual({
      columns: [
        { ...profileColumns[0], header: "Number" },
        profileColumns[1],
        profileColumns[2],
      ],
      fields: { column0: 0, column1: 1, column2: 2 },
      hidden: 0,
      renamed: 1,
    });
  });
});

describe("buildColumns with duplicate formats", () => {
  // Mirrors a profile like "CountOnly" that shows the same format in
  // several columns: gui.column.format: "No.", "%m", "Count", "%m"
  const duplicateStatus = {
    frames: 10,
    duration: 0,
    columns: ["No.", "Count"],
    column_info: [
      { title: "No.", format: "%m", visible: true, display: "R" },
      { title: "Count", format: "%m", visible: true, display: "R" },
    ],
  } as StatusResponse;

  it("disambiguates repeated formats with an occurrence suffix", () => {
    expect(buildColumns(info, duplicateStatus, [])).toEqual({
      columns: [
        { key: "%m", header: "No.", kind: "profile", filterable: true },
        { key: "%m#2", header: "Count", kind: "profile", filterable: true },
      ],
      fields: {},
      hidden: 0,
      renamed: 0,
    });
  });

  it("hides only the removed occurrence, not every column sharing the format", () => {
    expect(buildColumns(info, duplicateStatus, [], ["%m"])).toEqual({
      columns: [
        { key: "%m#2", header: "Count", kind: "profile", filterable: true },
      ],
      fields: { column0: 0 },
      hidden: 1,
      renamed: 0,
    });
    expect(buildColumns(info, duplicateStatus, [], ["%m#2"])).toEqual({
      columns: [
        { key: "%m", header: "No.", kind: "profile", filterable: true },
      ],
      fields: { column0: 0 },
      hidden: 1,
      renamed: 0,
    });
  });

  it("keeps keys stable when the first occurrence is hidden", () => {
    // The remaining column keeps its "#2" key so a later reset or a
    // removal of the other occurrence still matches.
    const once = buildColumns(info, duplicateStatus, [], ["%m"]);
    expect(once.columns[0].key).toBe("%m#2");
    const twice = buildColumns(info, duplicateStatus, [], ["%m", "%m#2"]);
    expect(twice.columns).toEqual([]);
    expect(twice.hidden).toBe(2);
  });

  it("renames each occurrence independently", () => {
    const renamed = new Map([
      ["%m", "Number"],
      ["%m#2", "Total"],
    ]);
    const setup = buildColumns(info, duplicateStatus, [], [], renamed);
    expect(setup.columns.map((column) => column.header)).toEqual([
      "Number",
      "Total",
    ]);
    expect(setup.renamed).toBe(2);
  });

  it("disambiguates repeated custom column formats", () => {
    const customDuplicates = {
      frames: 10,
      duration: 0,
      columns: ["port", "port again"],
      column_info: [
        {
          title: "port",
          format: "%Cus:tcp.port:0",
          visible: true,
          display: "R",
        },
        {
          title: "port again",
          format: "%Cus:tcp.port:0",
          visible: true,
          display: "R",
        },
      ],
    } as StatusResponse;
    const setup = buildColumns(info, customDuplicates, [], ["tcp.port:0#2"]);
    expect(setup.columns.map((column) => column.key)).toEqual(["tcp.port:0"]);
    expect(setup.fields).toEqual({ column0: "tcp.port:0" });
  });
});

describe("profileColumnEntries", () => {
  it("keeps profile columns in order and appends additions as custom columns", () => {
    expect(
      profileColumnEntries(
        status,
        [],
        [{ title: "Source Port", field: "udp.srcport" }],
        null,
      ),
    ).toEqual([
      { title: "No.", format: "%m" },
      { title: "Time", format: "%t" },
      { title: "Info", format: "%i" },
      { title: "Source Port", format: "%Cus:udp.srcport:0:R" },
    ]);
  });

  it("drops removed columns, matching custom keys like buildColumns", () => {
    const custom = {
      ...status,
      columns: ["No.", "port"],
      column_info: [
        { title: "No.", format: "%m", visible: true, display: "R" },
        {
          title: "port",
          format: "%Cus:tcp.port:0:R",
          visible: true,
          display: "R",
        },
      ],
    } as StatusResponse;
    expect(profileColumnEntries(custom, ["tcp.port:0:R"], [], null)).toEqual([
      { title: "No.", format: "%m" },
    ]);
    // Custom formats pass through verbatim when kept.
    expect(profileColumnEntries(custom, [], [], null)).toEqual([
      { title: "No.", format: "%m" },
      { title: "port", format: "%Cus:tcp.port:0:R" },
    ]);
  });

  it("falls back to the header when a title is missing", () => {
    const untitled = {
      ...status,
      column_info: [
        { title: "", format: "%m", visible: true, display: "R" },
        { title: "Time", format: "%t", visible: true, display: "R" },
        { title: "Info", format: "%i", visible: true, display: "R" },
      ],
    } as StatusResponse;
    expect(profileColumnEntries(untitled, [], [], null)[0]).toEqual({
      title: "No.",
      format: "%m",
    });
  });

  it("rejects inconsistent column info", () => {
    const inconsistent = {
      frames: 10,
      duration: 0,
      columns: ["No.", "Time"],
    } as StatusResponse;
    expect(() => profileColumnEntries(inconsistent, [], [], null)).toThrow(
      "Inconsistent column info",
    );
  });
});

describe("profileColumnEntries with duplicate formats", () => {
  const duplicateStatus = {
    frames: 10,
    duration: 0,
    columns: ["No.", "Count"],
    column_info: [
      { title: "No.", format: "%m", visible: true, display: "R" },
      { title: "Count", format: "%m", visible: true, display: "R" },
    ],
  } as StatusResponse;

  it("drops only the removed occurrence", () => {
    expect(profileColumnEntries(duplicateStatus, ["%m"], [], null)).toEqual([
      { title: "Count", format: "%m" },
    ]);
    expect(profileColumnEntries(duplicateStatus, ["%m#2"], [], null)).toEqual([
      { title: "No.", format: "%m" },
    ]);
  });

  it("applies renames per occurrence", () => {
    const renamed = new Map([
      ["%m", "Number"],
      ["%m#2", "Total"],
    ]);
    expect(
      profileColumnEntries(duplicateStatus, [], [], null, renamed),
    ).toEqual([
      { title: "Number", format: "%m" },
      { title: "Total", format: "%m" },
    ]);
  });

  it("orders occurrences by their individual keys", () => {
    expect(
      profileColumnEntries(duplicateStatus, [], [], ["%m#2", "%m"]),
    ).toEqual([
      { title: "Count", format: "%m" },
      { title: "No.", format: "%m" },
    ]);
  });
});

describe("profileColumnEntries ordering", () => {
  it("orders entries by the reported arrangement", () => {
    expect(
      profileColumnEntries(
        status,
        [],
        [{ title: "Source Port", field: "udp.srcport" }],
        ["%i", "udp.srcport", "%m"],
      ),
    ).toEqual([
      { title: "Info", format: "%i" },
      { title: "Source Port", format: "%Cus:udp.srcport:0:R" },
      { title: "No.", format: "%m" },
      // Without a saved position, columns follow in default relative order.
      { title: "Time", format: "%t" },
    ]);
  });

  it("keeps the default order without an arrangement", () => {
    expect(profileColumnEntries(status, ["%t"], [], null)).toEqual([
      { title: "No.", format: "%m" },
      { title: "Info", format: "%i" },
    ]);
  });

  it("applies renames to profile and addition titles", () => {
    const renamed = new Map([
      ["%t", "Timestamp"],
      ["udp.srcport", "Source Port"],
    ]);
    expect(
      profileColumnEntries(
        status,
        [],
        [{ title: "udp.srcport", field: "udp.srcport" }],
        null,
        renamed,
      ),
    ).toEqual([
      { title: "No.", format: "%m" },
      { title: "Timestamp", format: "%t" },
      { title: "Info", format: "%i" },
      { title: "Source Port", format: "%Cus:udp.srcport:0:R" },
    ]);
  });
});
