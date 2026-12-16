/**
 * GenBank location-string parser and display-part builder.
 *
 * Produces a `LocationNode` tree (shared contract type) from a GenBank location
 * string, and derives the display `FeaturePart[]`, strand and biological order
 * against a record length/topology. Non-computable locations (`order`, remote,
 * unsupported, between, fuzzy) are retained structurally and marked derived
 * unavailable — never flattened to a guessed exact coordinate.
 *
 * Reuses the task-01 coordinate primitives (`externalToInternal`,
 * `windowIntervals`, `extractLocation`) for exact semantics.
 */
import type { Diagnostic, LocationNode, FeaturePart, Strand, Topology, FuzzKind } from '../types.ts';
import { error } from './errors.ts';
import { windowIntervals } from './../window.ts';

function numberAt(s: string, i: number): { value: number; next: number } | null {
  let j = i;
  while (j < s.length && s[j]! >= '0' && s[j]! <= '9') j++;
  if (j === i) return null;
  const value = Number(s.slice(i, j));
  return Number.isSafeInteger(value) ? { value, next: j } : null;
}

function parseRange(s: string): LocationNode {
  const lower = s.toLowerCase();
  if (lower.startsWith('complement(') && s.endsWith(')')) {
    const inner = parseLocationNode(s.slice('complement('.length, -1));
    return { kind: 'complement', child: inner };
  }
  if (lower.startsWith('join(') && s.endsWith(')')) {
    const body = s.slice('join('.length, -1);
    const children = splitTopLevel(body).map(parseLocationNode);
    return { kind: 'join', children };
  }
  if (lower.startsWith('order(') && s.endsWith(')')) {
    const body = s.slice('order('.length, -1);
    const children = splitTopLevel(body).map(parseLocationNode);
    return { kind: 'order', children };
  }
  // remote accession:... 
  const remoteMatch = /^([A-Za-z0-9_.]+):(.+)$/.exec(s);
  if (remoteMatch) {
    const childText = remoteMatch[2]!;
    const child = /^\d/.test(childText) ? parseRange(childText) : null;
    return { kind: 'remote', accession: remoteMatch[1]!, child };
  }

  // fuzz prefixes/suffixes
  let startFuzz: FuzzKind = 'exact';
  let endFuzz: FuzzKind = 'exact';
  let body = s;
  if (body.startsWith('<')) { startFuzz = 'before'; body = body.slice(1); }
  else if (body.startsWith('>')) { startFuzz = 'after'; body = body.slice(1); }
  if (body.endsWith('>')) { endFuzz = 'after'; body = body.slice(0, -1); }
  else if (body.endsWith('<')) { endFuzz = 'before'; body = body.slice(0, -1); }

  // between-site: start^end (both boundaries)
  const caret = body.indexOf('^');
  if (caret >= 0) {
    const a = numberAt(body, 0);
    const b = numberAt(body, caret + 1);
    if (a && b && b.next === body.length) {
      return { kind: 'between', boundary: a.value, raw: s };
    }
    return { kind: 'unsupported', raw: s, reasonCode: 'BETWEEN_MALFORMED' };
  }

  // GenBank text is 1-based both-inclusive; the public LocationNode is 0-based
  // half-open (docs/interface-contracts.md), so convert once, here, and never
  // again downstream.
  const dotdot = body.indexOf('..');
  if (dotdot >= 0) {
    const a = numberAt(body, 0);
    let endOffset = dotdot + 2;
    if (body[endOffset] === '>') { endFuzz = 'after'; endOffset++; }
    else if (body[endOffset] === '<') { endFuzz = 'before'; endOffset++; }
    const b = numberAt(body, endOffset);
    if (a && b && b.next === body.length && a.value >= 1 && b.value >= a.value) {
      return {
        kind: 'range',
        start: a.value - 1,
        end: b.value,
        startFuzz,
        endFuzz,
      };
    }
    return { kind: 'unsupported', raw: s, reasonCode: 'RANGE_MALFORMED' };
  }
  // single base s..s is the non-empty internal interval [s-1,s)
  const single = numberAt(body, 0);
  if (single && single.next === body.length && single.value >= 1) {
    return { kind: 'range', start: single.value - 1, end: single.value, startFuzz, endFuzz };
  }
  return { kind: 'unsupported', raw: s, reasonCode: 'UNPARSEABLE' };
}

export function parseLocationNode(s: string): LocationNode {
  const trimmed = s.trim();
  if (trimmed.length === 0) {
    return { kind: 'unsupported', raw: s, reasonCode: 'EMPTY_LOCATION' };
  }
  return parseRange(trimmed);
}

/** Split a join/order body on top-level commas (not inside nested parens). */
export function splitTopLevel(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim().length > 0) out.push(cur);
  return out;
}

export interface LocationParts {
  parts: FeaturePart[];
  strand: Strand;
  biologicalPartOrder: number[] | null;
  containsUnsupported: boolean;
}

/** Context for diagnostics raised while deriving display parts. */
export interface LocationPartsContext {
  sourceFileId?: string;
  featureId?: string;
  /** Receives `LOCATION_OUT_OF_BOUNDS` errors; without it the part is dropped. */
  diagnostics?: Diagnostic[];
}

/**
 * Compute display `FeaturePart[]` for a location node. `lengthBp` and
 * `topology` are the record's sequence length and topology. A part that falls
 * outside the reference is reported, never clamped into range.
 */
export function locationParts(
  node: LocationNode,
  lengthBp: number,
  topology: Topology,
  context: LocationPartsContext = {},
): LocationParts {
  const parts: FeaturePart[] = [];
  let strand: Strand = '+';
  let order: number[] | null = [];
  let containsUnsupported = false;

  function walk(n: LocationNode, localStrand: Strand): void {
    switch (n.kind) {
      case 'range': {
        const len = n.end - n.start;
        if (n.start < 0 || len <= 0 || len > lengthBp) {
          reportOutOfBounds(n.start, n.end);
          return;
        }
        if (n.end > lengthBp) {
          // A range that runs past the last base is only meaningful as a wrap on
          // a circular record; anything else is an error, never a clamp.
          if (topology === 'circular') {
            for (const seg of windowIntervals(n.start, len, lengthBp, 'circular')) {
              pushPart(seg, n, localStrand);
            }
            return;
          }
          reportOutOfBounds(n.start, n.end);
          return;
        }
        pushPart({ start: n.start, end: n.end }, n, localStrand);
        return;
      }
      case 'between':
        containsUnsupported = true;
        return;
      case 'join':
      case 'order': {
        if (n.kind === 'order') containsUnsupported = true;
        for (const child of n.children) walk(child, localStrand);
        return;
      }
      case 'complement': {
        // children extracted with localStrand flipped for biological order, but
        // display parts stay on reference coordinates.
        const first = order!.length;
        walk(n.child, flip(localStrand));
        // RC reverses only this subtree. join(RC(a),RC(b)) retains a,b;
        // RC(join(a,b)) reads b,a. Strand alone cannot distinguish them.
        const reversed = order!.slice(first).reverse();
        order!.length = first;
        for (const index of reversed) order!.push(index);
        return;
      }
      case 'remote':
        containsUnsupported = true;
        if (n.child) walk(n.child, localStrand);
        return;
      case 'unsupported':
        containsUnsupported = true;
        return;
      default: {
        const _exhaustive: never = n;
        containsUnsupported = true;
      }
    }
  }

  function reportOutOfBounds(start: number, end: number): void {
    context.diagnostics?.push(
      error(
        'LOCATION_OUT_OF_BOUNDS',
        `location [${start},${end}) of feature '${context.featureId ?? '(unknown)'}' is outside reference length ${lengthBp}`,
        { sourceFileId: context.sourceFileId, featureId: context.featureId },
      ),
    );
  }

  function pushPart(iv: { start: number; end: number }, n: LocationNode, s: Strand): void {
    parts.push({
      sourcePartId: null,
      start: iv.start,
      end: iv.end,
      strand: s,
      phase: null,
      partialStart: n.kind === 'range' && n.startFuzz !== 'exact',
      partialEnd: n.kind === 'range' && n.endFuzz !== 'exact',
    });
    order!.push(parts.length - 1);
  }

  function flip(s: Strand): Strand {
    if (s === '+') return '-';
    if (s === '-') return '+';
    return s;
  }

  walk(node, '+');
  if (parts.length > 0) {
    // Parts already carry the strand of their innermost complement, so the
    // feature strand must come from them (a nested `join(complement(a),
    // complement(b))` is '-' even though the root node is a join).
    strand = parts[0]!.strand;
    const strands = new Set(parts.map((p) => p.strand));
    if (strands.size > 1) {
      // Mixed strand has no single biological part order: report unknown
      // instead of guessing a concatenation order.
      order = null;
    }
  }
  if (node.kind === 'order') order = null;

  return { parts, strand, biologicalPartOrder: order, containsUnsupported };
}
