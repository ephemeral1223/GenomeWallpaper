/**
 * Location-tree sequence extraction.
 *
 * Exact extraction semantics per `docs/scientific-contract.md` §3.2:
 *   extract(range [s,e))      = reference.slice(s,e)
 *   extract(join(children))   = concat(children.map(extract))
 *   extract(complement(child))= reverseComplement(extract(child))
 *   extract(order / remote / unsupported / fuzzy-exactness-required) = unavailable
 *
 * Non-computable locations return `unavailable` with a stable reason and keep
 * the original expression context; they are never silently flattened to a
 * surrounding min/max interval. Extraction must NOT reorder slices for display
 * purposes (drawing sort is separate from biological extraction order).
 */

import type { LocationNode } from './types.ts';
import { reverseComplement } from './alphabet.ts';

export type LocationExtraction =
  | { status: 'exact'; sequence: string }
  | {
      status: 'unavailable';
      reasonCode: string;
      /** The reason described for humans (keeps the original intent). */
      message: string;
    };

export type UnavailableReasonCode =
  | 'FUZZY_EXACTNESS_REQUIRED'
  | 'ORDER_NOT_SPLICEABLE'
  | 'BETWEEN_NOT_EXTRACTABLE'
  | 'REMOTE_NOT_EXTRACTABLE'
  | 'UNSUPPORTED_LOCATION'
  | 'RANGE_OUT_OF_BOUNDS';

export function unavailable(
  reasonCode: UnavailableReasonCode,
  message: string,
): LocationExtraction {
  return { status: 'unavailable', reasonCode, message };
}

export function extractLocation(
  node: LocationNode,
  reference: string,
  lengthBp: number,
): LocationExtraction {
  switch (node.kind) {
    case 'range': {
      if (node.startFuzz !== 'exact' || node.endFuzz !== 'exact') {
        return unavailable(
          'FUZZY_EXACTNESS_REQUIRED',
          `range with fuzzy endpoint (start=${node.startFuzz}, end=${node.endFuzz}) is not exactly extractable`,
        );
      }
      if (
        node.start < 0 ||
        node.end > lengthBp ||
        node.end <= node.start
      ) {
        return unavailable('RANGE_OUT_OF_BOUNDS', `range [${node.start},${node.end}) is invalid for length ${lengthBp}`);
      }
      return { status: 'exact', sequence: reference.slice(node.start, node.end) };
    }
    case 'join': {
      let out = '';
      for (const child of node.children) {
        const r = extractLocation(child, reference, lengthBp);
        if (r.status !== 'exact') {
          return r; // propagate the child's own unavailable reason
        }
        out += r.sequence;
      }
      return { status: 'exact', sequence: out };
    }
    case 'complement': {
      const r = extractLocation(node.child, reference, lengthBp);
      if (r.status !== 'exact') return r;
      return { status: 'exact', sequence: reverseComplement(r.sequence) };
    }
    case 'between':
      return unavailable(
        'BETWEEN_NOT_EXTRACTABLE',
        `a between/cut boundary (${node.raw}) is not an extractable base interval`,
      );
    case 'order':
      return unavailable(
        'ORDER_NOT_SPLICEABLE',
        'order locations preserve fragment order but are not guaranteed spliceable in that order',
      );
    case 'remote':
      return unavailable(
        'REMOTE_NOT_EXTRACTABLE',
        `remote accession '${node.accession}' is not extracted locally`,
      );
    case 'unsupported':
      return unavailable('UNSUPPORTED_LOCATION', node.reasonCode || 'unsupported location syntax');
    default: {
      const _exhaustive: never = node;
      return unavailable('UNSUPPORTED_LOCATION', 'unknown location node');
    }
  }
}
