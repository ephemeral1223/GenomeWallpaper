/**
 * Structured-clone transfer helpers (task 04).
 *
 * Worker messages carry raw sequence bytes; the contract requires them to be
 * *transferred* rather than copied, so the sender must not keep reading the
 * buffer afterwards. The transfer list is derived from the payload itself so no
 * caller has to remember which nested field holds the bytes.
 */

const MAX_DEPTH = 8;

function collect(node: unknown, level: number, seen: Set<unknown>, out: Transferable[]): void {
  if (node === null || typeof node !== "object" || level > MAX_DEPTH) return;
  if (seen.has(node)) return;
  seen.add(node);
  if (node instanceof ArrayBuffer) {
    out.push(node);
    return;
  }
  if (ArrayBuffer.isView(node)) {
    const buffer = node.buffer;
    if (buffer instanceof ArrayBuffer && !seen.has(buffer)) {
      seen.add(buffer);
      out.push(buffer);
    }
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collect(item, level + 1, seen, out);
    return;
  }
  for (const item of Object.values(node as Record<string, unknown>)) collect(item, level + 1, seen, out);
}

/** Every ArrayBuffer reachable from `value`, deduplicated. */
export function transferablesOf(value: unknown): Transferable[] {
  const out: Transferable[] = [];
  collect(value, 0, new Set<unknown>(), out);
  return out;
}
