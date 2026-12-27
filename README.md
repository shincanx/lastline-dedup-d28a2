# Last-Line Deduper — tag-packed backward dedup

[![make.fun](https://make.fun/badge/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133.svg)](https://make.fun/bounty/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133)
[![rank](https://make.fun/badge/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133/shincanx/lastline-dedup-d28a2/rank.svg)](https://make.fun/bounty/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133)
[![reward](https://make.fun/badge/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133/shincanx/lastline-dedup-d28a2/reward.svg)](https://make.fun/bounty/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133)

Entry for the [make.fun](https://make.fun/bounty/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133)
bounty "Last-Line Deduper: fastest Node 22 dedup": keep each distinct line
of a UTF-8 file exactly once, at its last occurrence, in the order of those
last occurrences, byte-exact, as fast as possible in Node 22 with only the
standard library.

## Approach

`main.ts` reads the single `<id>.in` file from `$MAKEFUN_INPUT_DIR`
(fallback `/input`) as raw bytes and writes `<id>.out` to
`$MAKEFUN_OUTPUT_DIR` (fallback `/output`). No line is ever decoded to a
string, so BOMs, combining marks and U+2028 survive byte-exactly and LF is
the only separator.

- The buffer is walked **backwards** line by line, so the first time a line
  is met is its last occurrence.
- A hand-rolled **open-addressing hash table** (one `Int32Array`) remembers
  lines already met. Each slot packs the kept line's offset (low bits) and
  the top bits of its FNV-1a hash as a tag (high bits) into one word,
  halving the table footprint versus a separate hash array — probes land at
  random in a table far larger than cache, so footprint is what matters.
  Equality is always decided by comparing every byte, so hash collisions
  can only cost time, never correctness.
- Short lines use one **fused backward scan** that finds the LF and hashes
  each byte as it passes. When a sample of the file shows long lines
  (average over 48 bytes), a native `lastIndexOf` finds the LF and the hash
  consumes four bytes per step — still hashing every byte, because lines
  that agree at both ends must not cluster into one bucket chain.
- Kept lines are **compacted in place** towards the end of the input
  buffer (short lines by a backward byte loop, long ones by `Buffer.copy`),
  so the answer is one subarray written with a single write: no output
  allocation, no per-line strings.
- A line equal to the line just processed is recognised against the
  previous line's kept copy without a table probe.

## Benchmarks

Local full-process runs (Node startup included, median of 11 interleaved
runs on a noisy shared VM; an empty `node -e ''` alone measured a 184 ms
median at the same time), against the previous entry's local numbers
(backward latin1 `Set`, median of 5) on identical generated profiles:

| profile | input | this entry | previous entry |
| --- | ---: | ---: | ---: |
| short-dup 200k lines | 1.40 MB | 195 ms | 419 ms |
| long-lines 12k lines | 5.88 MB | 223 ms | 265 ms |
| unicode 150k lines | 2.08 MB | 198 ms | 204 ms |
| all-unique 200k lines | 1.80 MB | 198 ms | 262 ms |
| all-same 200k lines | 2.00 MB | 186 ms | 161 ms |
| kit practice 739.5k lines | 4.10 MB | 256 ms | 521 ms |

The all-same row is startup-bound: Node startup alone now exceeds the
previous entry's whole 161 ms figure from a quieter moment. In-process
algorithm-only timings (median, same profiles) put this entry at roughly
6 ms on all-same and 47–50 ms on the practice file, versus roughly 20–50 ms
and 540–590 ms for a backward latin1-`Set` implementation.

All six public kit examples match the reference output byte for byte, and
the entry was verified against an independent naive reference on the
benchmark profiles plus edge cases (single line, single empty line, BOM,
unicode, all-same, all-unique, long lines sharing prefix/suffix/length,
and a misleading sample that forces the table to grow).

## License

MIT — see [LICENSE](LICENSE).
