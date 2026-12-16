# Science golden fixtures (task 01)

Hand-written assertions copied from `docs/scientific-contract.md`; they do not
depend on the implementation and are consumed by
`packages/core/test/contract-fixtures.test.ts`.

- Units: sequences are IUPAC DNA (uppercase); internal coordinates are 0-based
  half-open `[start,end)`; `range.start/end` inside a location node are internal.
- `GC%` is `(G+C)/(A+C+G+T)`, `GC skew` is `(G-C)/(G+C)`, `AT skew` is `(A-T)/(A+T)`.
- A null value with a reason code means "not computable", which must never be
  rendered as `0`.

Add cases here first when a golden value changes, and explain the change in the
submission report.
