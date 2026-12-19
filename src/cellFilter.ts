import type { TreeNode } from "./types/sharkd";

/**
 * Cell filters resolve from the frame's protocol tree — the same source
 * Wireshark's GUI uses. sharkd builds every tree node's `f` expression with
 * proto_construct_match_selected_string, the function behind "Apply as
 * Filter → Selected" in the packet details, so the expression carries the
 * field's raw value even when the column displays a resolved or formatted
 * form (MAC vendor names, resolved hostnames, rounded times). The rendered
 * cell text is never compared.
 */

/** Address fields for source columns; the last match in tree order wins. */
const SRC_ADDRESS_FIELDS = ["ip.src", "ipv6.src", "eth.src"];
const DST_ADDRESS_FIELDS = ["ip.dst", "ipv6.dst", "eth.dst"];
const NET_SRC_FIELDS = ["ip.src", "ipv6.src"];
const NET_DST_FIELDS = ["ip.dst", "ipv6.dst"];

/**
 * Candidate filter fields per standard column format. Address columns match
 * every candidate and resolve to the last one in tree order — the highest
 * dissected layer, mirroring how Wireshark fills these columns from
 * pinfo->src / pinfo->dst. Time formats map to the field behind the displayed
 * value; "%t" follows the relative-time field (Wireshark proper follows the
 * display-format preference). Formats without candidates — Info, ports,
 * cumulative bytes — are not filterable.
 */
const COLUMN_CANDIDATES: Record<string, string[]> = {
  "%m": ["frame.number"],
  "%L": ["frame.len"],
  "%t": ["frame.time_relative"],
  "%Rt": ["frame.time_relative"],
  "%At": ["frame.time"],
  "%Aut": ["frame.time_utc"],
  "%Yt": ["frame.time"],
  "%Yut": ["frame.time_utc"],
  "%YDOYt": ["frame.time"],
  "%YDOYut": ["frame.time_utc"],
  "%Tt": ["frame.time_delta"],
  "%Gt": ["frame.time_delta_displayed"],
  "%s": SRC_ADDRESS_FIELDS,
  "%rs": SRC_ADDRESS_FIELDS,
  "%us": SRC_ADDRESS_FIELDS,
  "%d": DST_ADDRESS_FIELDS,
  "%rd": DST_ADDRESS_FIELDS,
  "%ud": DST_ADDRESS_FIELDS,
  "%ns": NET_SRC_FIELDS,
  "%rns": NET_SRC_FIELDS,
  "%uns": NET_SRC_FIELDS,
  "%nd": NET_DST_FIELDS,
  "%rnd": NET_DST_FIELDS,
  "%und": NET_DST_FIELDS,
  "%hs": ["eth.src"],
  "%rhs": ["eth.src"],
  "%uhs": ["eth.src"],
  "%hd": ["eth.dst"],
  "%rhd": ["eth.dst"],
  "%uhd": ["eth.dst"],
};

/**
 * The format/field a column key resolves to for filtering. Keys disambiguate
 * profiles that reuse one format for several columns with a "#N" suffix (see
 * columnKeys in columnSetup); filtering works on the underlying format or
 * field, which is identical for every occurrence, so the suffix is stripped.
 * Format strings and field references never contain "#", so the suffix is
 * unambiguous.
 */
function baseKey(key: string): string {
  return key.replace(/#\d+$/, "");
}

/** Split a custom column key ("field:occurrence") into field and occurrence. */
function customField(key: string): { field: string; occurrence: number } {
  const separator = key.lastIndexOf(":");
  if (separator > 0) {
    const occurrence = Number(key.slice(separator + 1));
    if (Number.isInteger(occurrence)) {
      return { field: key.slice(0, separator), occurrence };
    }
  }
  return { field: key, occurrence: 0 };
}

/**
 * The candidate filter fields for a column key: the mapped candidates for
 * standard formats, or the field reference for custom profile columns
 * ("field:occurrence") and temporary additions ("field").
 */
export function candidatesFor(key: string): string[] {
  key = baseKey(key);
  if (!key) {
    return [];
  }
  if (key.startsWith("%")) {
    return COLUMN_CANDIDATES[key] ?? [];
  }
  const { field } = customField(key);
  return field ? [field] : [];
}

export function isProtocolColumn(key: string): boolean {
  return baseKey(key) === "%p";
}

export function isFilterable(key: string): boolean {
  return isProtocolColumn(key) || candidatesFor(key).length > 0;
}

/**
 * The filter field a tree node compares, taken from `fn` when sharkd reports
 * it and parsed from the `f` expression otherwise. Label-only nodes
 * (`f: "text"`) and protocol nodes (a bare protocol name) have no field.
 */
function nodeField(node: TreeNode): string | undefined {
  if (node.fn && node.fn !== "text") {
    return node.fn;
  }
  const expression = node.f;
  if (!expression || expression === "text") {
    return undefined;
  }
  const comparison = expression.indexOf(" ==");
  return comparison > 0 ? expression.slice(0, comparison) : undefined;
}

/**
 * Resolve the display filter for a frame-list cell from the frame's protocol
 * tree, returned as the matching tree node's ready-made `f` expression.
 *
 * - Protocol columns use the last protocol node — the highest layer, which is
 *   what the column displays.
 * - Custom columns use the node for their field at the column's occurrence
 *   (the first when the occurrence is 0, as with temporary additions).
 * - Standard columns use the last node matching any candidate field — the
 *   highest dissected layer, mirroring Wireshark's column filling.
 *
 * Returns undefined when the frame has no matching field.
 */
export function resolveCellFilter(
  tree: TreeNode[],
  key: string,
): string | undefined {
  key = baseKey(key);
  if (isProtocolColumn(key)) {
    let expression: string | undefined;
    const visit = (nodes: TreeNode[]) => {
      for (const node of nodes) {
        if (node.t === "proto" && node.f && node.f !== "text") {
          expression = node.f;
        }
        if (node.n) {
          visit(node.n);
        }
      }
    };
    visit(tree);
    return expression;
  }
  if (key.startsWith("%")) {
    const candidates = candidatesFor(key);
    if (candidates.length === 0) {
      return undefined;
    }
    let expression: string | undefined;
    const visit = (nodes: TreeNode[]) => {
      for (const node of nodes) {
        const field = nodeField(node);
        if (
          field &&
          candidates.includes(field) &&
          node.f &&
          node.f !== "text"
        ) {
          expression = node.f;
        }
        if (node.n) {
          visit(node.n);
        }
      }
    };
    visit(tree);
    return expression;
  }
  const { field, occurrence } = customField(key);
  if (!field) {
    return undefined;
  }
  const wanted = Math.max(occurrence, 1);
  let count = 0;
  let expression: string | undefined;
  const visit = (nodes: TreeNode[]): boolean => {
    for (const node of nodes) {
      if (nodeField(node) === field && node.f && node.f !== "text") {
        count++;
        if (count === wanted) {
          expression = node.f;
          return true;
        }
      }
      if (node.n && visit(node.n)) {
        return true;
      }
    }
    return false;
  };
  visit(tree);
  return expression;
}
