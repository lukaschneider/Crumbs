/** biome-ignore-all lint/style/useNamingConvention: Mocks mirror sharkd's snake_case wire format. */
import { describe, expect, it } from "vitest";
import { buildColumns } from "../src/columnSetup";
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

describe("buildColumns", () => {
  it("leaves fields empty without additions so sharkd uses profile defaults", () => {
    expect(buildColumns(info, status, [])).toEqual({
      headers: ["No.", "Time", "Info"],
      fields: {},
    });
  });

  it("reconstructs profile columns and appends additions as custom fields", () => {
    expect(
      buildColumns(info, status, [
        { title: "udp.srcport", field: "udp.srcport" },
      ]),
    ).toEqual({
      headers: ["No.", "Time", "Info", "udp.srcport"],
      fields: { column0: 0, column1: 1, column2: 2, column3: "udp.srcport:0" },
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
      ]).fields,
    ).toEqual({
      column0: 0,
      column1: "tcp.port:-1",
      column2: "dns.qry.name:0",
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
});
