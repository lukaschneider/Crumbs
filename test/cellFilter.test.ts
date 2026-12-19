import { describe, expect, it } from "vitest";
import {
  candidatesFor,
  isFilterable,
  isProtocolColumn,
  resolveCellFilter,
} from "../src/cellFilter";
import type { TreeNode } from "../src/types/sharkd";

describe("candidatesFor", () => {
  it("maps number, length and time formats to their fields", () => {
    expect(candidatesFor("%m")).toEqual(["frame.number"]);
    expect(candidatesFor("%L")).toEqual(["frame.len"]);
    expect(candidatesFor("%t")).toEqual(["frame.time_relative"]);
    expect(candidatesFor("%At")).toEqual(["frame.time"]);
  });

  it("offers address families for source and destination formats", () => {
    expect(candidatesFor("%s")).toEqual(["ip.src", "ipv6.src", "eth.src"]);
    expect(candidatesFor("%d")).toEqual(["ip.dst", "ipv6.dst", "eth.dst"]);
    expect(candidatesFor("%rs")).toEqual(["ip.src", "ipv6.src", "eth.src"]);
    expect(candidatesFor("%hs")).toEqual(["eth.src"]);
    expect(candidatesFor("%hd")).toEqual(["eth.dst"]);
    expect(candidatesFor("%ns")).toEqual(["ip.src", "ipv6.src"]);
  });

  it("returns no candidates for the protocol and unmapped formats", () => {
    expect(candidatesFor("%p")).toEqual([]);
    expect(candidatesFor("%i")).toEqual([]);
    expect(candidatesFor("%q")).toEqual([]);
  });

  it("strips the occurrence from custom profile column keys", () => {
    expect(candidatesFor("tcp.port:-1")).toEqual(["tcp.port"]);
    expect(candidatesFor("dns.qry.name:0")).toEqual(["dns.qry.name"]);
    expect(candidatesFor("eth.dst:2")).toEqual(["eth.dst"]);
  });

  it("passes temporary addition field references through", () => {
    expect(candidatesFor("udp.srcport")).toEqual(["udp.srcport"]);
  });

  it("returns no candidates for empty keys", () => {
    expect(candidatesFor("")).toEqual([]);
  });

  it("strips the duplicate-occurrence suffix from keys", () => {
    expect(candidatesFor("%m#2")).toEqual(["frame.number"]);
    expect(candidatesFor("%s#3")).toEqual(["ip.src", "ipv6.src", "eth.src"]);
    expect(candidatesFor("tcp.port:0#2")).toEqual(["tcp.port"]);
    expect(candidatesFor("udp.srcport#2")).toEqual(["udp.srcport"]);
  });
});

describe("isFilterable", () => {
  it("is true for mapped formats, the protocol column and field references", () => {
    expect(isFilterable("%s")).toBe(true);
    expect(isFilterable("%t")).toBe(true);
    expect(isFilterable("%p")).toBe(true);
    expect(isFilterable("tcp.port:0")).toBe(true);
    expect(isFilterable("udp.srcport")).toBe(true);
  });

  it("is false for unmapped formats and empty keys", () => {
    expect(isFilterable("%i")).toBe(false);
    expect(isFilterable("%q")).toBe(false);
    expect(isFilterable("")).toBe(false);
  });

  it("is unaffected by the duplicate-occurrence suffix", () => {
    expect(isFilterable("%m#2")).toBe(true);
    expect(isFilterable("%i#2")).toBe(false);
    expect(isFilterable("%p#2")).toBe(true);
  });
});

describe("isProtocolColumn", () => {
  it("only matches the protocol format", () => {
    expect(isProtocolColumn("%p")).toBe(true);
    expect(isProtocolColumn("%s")).toBe(false);
    expect(isProtocolColumn("udp.srcport")).toBe(false);
  });

  it("matches suffixed duplicates of the protocol format", () => {
    expect(isProtocolColumn("%p#2")).toBe(true);
    expect(isProtocolColumn("%s#2")).toBe(false);
  });
});

describe("resolveCellFilter", () => {
  // A tree shaped like real sharkd output for an Ethernet/IPv4/UDP frame:
  // protocol nodes carry the bare protocol name, field nodes the comparison.
  const tree: TreeNode[] = [
    { l: "Frame 1: 42 bytes", t: "proto", f: "frame", fn: "frame" },
    { l: "Frame Number: 1", f: "frame.number == 1", fn: "frame.number" },
    { l: "Frame Length: 42 bytes", f: "frame.len == 42", fn: "frame.len" },
    {
      l: "Time since reference or first frame: 0.000000000 seconds",
      f: "frame.time_relative == 0.000000000",
      fn: "frame.time_relative",
      g: true,
    },
    { l: "Ethernet II", t: "proto", f: "eth", fn: "eth" },
    {
      l: "Destination: CIMSYS_33:44:55 (00:11:22:33:44:55)",
      f: "eth.dst == 00:11:22:33:44:55",
      fn: "eth.dst",
      n: [
        {
          l: "LG bit: Globally unique",
          f: "eth.dst.lg == False",
          fn: "eth.dst.lg",
        },
      ],
    },
    {
      l: "Source: 66:77:88:99:aa:bb (66:77:88:99:aa:bb)",
      f: "eth.src == 66:77:88:99:aa:bb",
      fn: "eth.src",
    },
    { l: "Internet Protocol Version 4", t: "proto", f: "ip", fn: "ip" },
    { l: "Source Address: 192.0.2.1", f: "ip.src == 192.0.2.1", fn: "ip.src" },
    {
      l: "Destination Address: 198.51.100.2",
      f: "ip.dst == 198.51.100.2",
      fn: "ip.dst",
    },
    { l: "User Datagram Protocol", t: "proto", f: "udp", fn: "udp" },
    { l: "Source Port: 1234", f: "udp.srcport == 1234", fn: "udp.srcport" },
    { l: "Timestamps", f: "text", fn: "text", g: true },
  ];

  it("resolves standard columns to the last matching field in tree order", () => {
    // The Source column shows the highest-layer address: ip.src wins over
    // the earlier eth.src node.
    expect(resolveCellFilter(tree, "%s")).toBe("ip.src == 192.0.2.1");
    expect(resolveCellFilter(tree, "%d")).toBe("ip.dst == 198.51.100.2");
    expect(resolveCellFilter(tree, "%m")).toBe("frame.number == 1");
    expect(resolveCellFilter(tree, "%L")).toBe("frame.len == 42");
    expect(resolveCellFilter(tree, "%t")).toBe(
      "frame.time_relative == 0.000000000",
    );
  });

  it("uses the raw value behind resolved column displays", () => {
    // The label shows the resolved vendor name; the filter uses the raw MAC.
    expect(resolveCellFilter(tree, "%hd")).toBe("eth.dst == 00:11:22:33:44:55");
    expect(resolveCellFilter(tree, "%hs")).toBe("eth.src == 66:77:88:99:aa:bb");
  });

  it("resolves the protocol column to the highest-layer protocol node", () => {
    expect(resolveCellFilter(tree, "%p")).toBe("udp");
  });

  it("skips label-only nodes and protocol nodes when matching fields", () => {
    // "Timestamps" carries f: "text" and must not match anything.
    expect(resolveCellFilter(tree, "text")).toBeUndefined();
    expect(resolveCellFilter(tree, "%i")).toBeUndefined();
    expect(resolveCellFilter(tree, "%q")).toBeUndefined();
  });

  it("resolves custom columns by field, honouring the occurrence", () => {
    const repeated: TreeNode[] = [
      { l: "Source Port: 1234", f: "udp.srcport == 1234", fn: "udp.srcport" },
      {
        l: "Source Port: 53",
        f: "udp.srcport == 53",
        fn: "udp.srcport",
      },
    ];
    expect(resolveCellFilter(repeated, "udp.srcport")).toBe(
      "udp.srcport == 1234",
    );
    expect(resolveCellFilter(repeated, "udp.srcport:0")).toBe(
      "udp.srcport == 1234",
    );
    expect(resolveCellFilter(repeated, "udp.srcport:2")).toBe(
      "udp.srcport == 53",
    );
    expect(resolveCellFilter(repeated, "udp.srcport:3")).toBeUndefined();
    expect(resolveCellFilter(tree, "udp.srcport")).toBe("udp.srcport == 1234");
    expect(resolveCellFilter(tree, "tcp.srcport")).toBeUndefined();
  });

  it("matches fields parsed from the expression when fn is absent", () => {
    const legacy: TreeNode[] = [
      { l: "Source: 66:77:88:99:aa:bb", f: "eth.src == 66:77:88:99:aa:bb" },
      { l: "Source Address: 192.0.2.1", f: "ip.src == 192.0.2.1" },
    ];
    expect(resolveCellFilter(legacy, "%s")).toBe("ip.src == 192.0.2.1");
    expect(resolveCellFilter(legacy, "%hs")).toBe(
      "eth.src == 66:77:88:99:aa:bb",
    );
  });

  it("returns undefined for empty trees", () => {
    expect(resolveCellFilter([], "%s")).toBeUndefined();
    expect(resolveCellFilter([], "%p")).toBeUndefined();
    expect(resolveCellFilter([], "udp.srcport")).toBeUndefined();
  });

  it("resolves suffixed duplicate keys like their base key", () => {
    expect(resolveCellFilter(tree, "%m#2")).toBe("frame.number == 1");
    expect(resolveCellFilter(tree, "%s#2")).toBe("ip.src == 192.0.2.1");
    expect(resolveCellFilter(tree, "%p#2")).toBe("udp");
    expect(resolveCellFilter(tree, "udp.srcport:0#2")).toBe(
      "udp.srcport == 1234",
    );
  });
});
