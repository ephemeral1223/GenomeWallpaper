/**
 * Six-frame ORF candidate analysis (task 03).
 *
 * Per `docs/scientific-contract.md` §5.4 / O90, S91, S177:
 *   - independent `AnalysisOptions`, default `orfEnabled=false`, table 11,
 *     minLengthNt=90.
 *   - only complete start -> first in-frame stop candidates, length >= min
 *     (start and stop both included); shortest protein is 29 aa.
 *   - ambiguous codons interrupt a candidate; an ORF never crosses them.
 *   - circular: start must lie in `[0,N)` and span <= N; scanning uses a bounded
 *     doubled view. Dedup by (strand, physical stop) keeping the longest, then
 *     by reference start; >200k candidates => ANALYSIS_LIMIT_EXCEEDED.
 */
import type {
  AnalysisOptions,
  Interval,
  OrfCandidate,
  OrfResult,
  Topology,
} from '../types.ts';
import { reverseComplement } from '../alphabet.ts';
import { isStart, isStop, isAmbiguousCodon, type GeneticTableId } from './genetic-codes.ts';

const ANALYSIS_LIMIT = 200_000;

interface RawCandidate {
  strand: '+' | '-';
  frame: 0 | 1 | 2;
  analysisStart: number;
  span: number;
}

function codonAt(s: string, pos: number): string {
  return (s[pos] ?? '') + (s[pos + 1] ?? '') + (s[pos + 2] ?? '');
}

/**
 * Scan one strand for start->first-stop ORFs over a possibly-doubled chain.
 * `scanLen` is the bounded forward window; starts considered are `[0,N)`.
 */
function scanChain(
  scanChain: string,
  N: number,
  minLen: number,
  tableId: GeneticTableId,
  strand: '+' | '-',
): RawCandidate[] {
  const scanLen = scanChain.length;
  const raw: RawCandidate[] = [];
  // Single pass (O(scanLen)): candidates in frame f only read codons at
  // f, f+3, ... The contract "each start -> first stop" means every start
  // codon seen since the last stop/ambiguous boundary maps to the next stop
  // (ambiguous codons interrupt that run). Processing per frame lets a start
  // be examined at most once, avoiding the naive O(N^2) when no stop exists.
  for (const frame of [0, 1, 2] as const) {
    const activeStarts: number[] = [];
    for (let p = frame; p + 3 <= scanLen; p += 3) {
      const codon = codonAt(scanChain, p);
      if (isAmbiguousCodon(codon)) {
        activeStarts.length = 0;
        continue;
      }
      if (isStop(codon)) {
        for (const st of activeStarts) {
          const span = p + 3 - st;
          if (span >= minLen && span <= N) {
            raw.push({ strand, frame, analysisStart: st, span });
          }
        }
        activeStarts.length = 0;
        continue;
      }
      // Normal codon: a start in [0,N) becomes a pending candidate.
      if (p < N && isStart(codon, tableId)) {
        activeStarts.push(p);
      }
    }
  }
  return raw;
}

interface RefCandidate {
  strand: '+' | '-';
  frame: 0 | 1 | 2;
  refStart: number;
  span: number;
  intervals: Interval[];
}

/** Map an analysis-chain candidate to reference-coordinate intervals. */
function toRef(c: RawCandidate, N: number): RefCandidate {
  const A = c.analysisStart;
  const span = c.span;
  if (c.strand === '+') {
    return {
      strand: '+',
      frame: c.frame,
      refStart: A,
      span,
      intervals: splitInterval(A, A + span, N),
    };
  }
  // negative strand: analysis [A, A+span) maps to reference [N-(A+span), N-A)
  const refLo = N - (A + span);
  const refHi = N - A;
  return {
    strand: '-',
    frame: c.frame,
    refStart: ((refLo % N) + N) % N,
    span,
    intervals: splitInterval(refLo, refHi, N),
  };
}

function splitInterval(lo: number, hi: number, N: number): Interval[] {
  if (lo >= 0 && hi <= N) return [{ start: lo, end: hi }];
  const len = hi - lo;
  if (len > N) return [];
  const start = ((lo % N) + N) % N;
  const end = ((hi % N) + N) % N;
  if (start < end) return [{ start, end }];
  return [
    { start, end: N },
    { start: 0, end },
  ];
}

function dedupe(raw: RawCandidate[], N: number): RefCandidate[] {
  // keep longest candidate per (strand, physical stop)
  const byStop = new Map<string, RawCandidate>();
  for (const c of raw) {
    const stopRef = ((c.analysisStart + c.span - 3) % N + N) % N;
    const key = c.strand + ':' + stopRef;
    const prev = byStop.get(key);
    if (!prev || c.span > prev.span || (c.span === prev.span && c.analysisStart < prev.analysisStart)) {
      byStop.set(key, c);
    }
  }
  const mapped: RefCandidate[] = [];
  const seen = new Set<string>();
  for (const c of byStop.values()) {
    const m = toRef(c, N);
    const key = m.strand + ':' + m.refStart + ':' + m.span;
    if (seen.has(key)) continue;
    seen.add(key);
    mapped.push(m);
  }
  mapped.sort((a, b) => a.refStart - b.refStart || a.span - b.span);
  return mapped;
}

export function analyzeOrf(
  reference: string,
  topology: Topology,
  options: AnalysisOptions,
  datasetRevision: string,
  analysisRevision: string,
  recordId: string,
): OrfResult {
  if (!options.orfEnabled) {
    return {
      datasetRevision,
      analysisRevision,
      recordId,
      status: 'disabled',
      candidates: [],
      reasonCode: 'ORF_DISABLED',
    };
  }
  const N = reference.length;
  const minLen = options.orfMinLengthNt;
  const tableId = options.orfTableId;
  const chain = reference.toUpperCase();
  const circular = topology === 'circular';

  // For circular, scan a bounded doubled view so a candidate may cross the
  // origin; starts are still restricted to [0,N).
  const plusChain = circular ? chain + chain : chain;
  const rc = reverseComplement(chain);
  const minusChain = circular ? rc + rc : rc;

  const plus = scanChain(plusChain, N, minLen, tableId, '+');
  const minus = scanChain(minusChain, N, minLen, tableId, '-');

  const all = plus.concat(minus);
  if (all.length > ANALYSIS_LIMIT) {
    return {
      datasetRevision,
      analysisRevision,
      recordId,
      status: 'error',
      candidates: [],
      reasonCode: 'ANALYSIS_LIMIT_EXCEEDED',
    };
  }

  const refs = dedupe(all, N);
  const candidates: OrfCandidate[] = refs.map((r) => {
    const sc = candidateCodons(plusChain, minusChain, r, circular, N);
    return {
      id: `${recordId}:orf:${r.strand}:${r.frame}:${r.refStart}`,
      recordId,
      strand: r.strand,
      frame: r.frame,
      intervals: r.intervals,
      lengthNt: r.span,
      tableId,
      startCodon: sc.start,
      stopCodon: sc.stop,
      evidence: 'candidate' as const,
    };
  });

  return {
    datasetRevision,
    analysisRevision,
    recordId,
    status: 'ready',
    candidates,
    reasonCode: null,
  };
}

function candidateCodons(
  plusChain: string,
  minusChain: string,
  r: RefCandidate,
  circular: boolean,
  N: number,
): { start: string; stop: string } {
  // Codons are read in analysis-chain coordinates, then mapped back: a minus
  // candidate covering reference [refStart, refStart+span) began at analysis
  // offset N-refStart-span (mod N), never at refStart itself.
  const a =
    r.strand === '+'
      ? r.refStart
      : (((N - r.refStart - r.span) % N) + N) % N;
  const view = r.strand === '+' ? plusChain : minusChain;
  const text = circular ? view + view : view;
  return { start: codonAt(text, a), stop: codonAt(text, a + r.span - 3) };
}
