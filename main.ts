// Last-Line Deduper: keep each distinct line once, at its last occurrence.
//
// The whole input is read as raw bytes and walked backwards line by line,
// so the first time a line is met on this walk is its last occurrence in
// the file. No line is ever decoded to a string: LF is the only separator
// and nothing is trimmed, folded or stripped, so the result is byte-exact
// for BOMs, combining marks, U+2028 and every other byte sequence.
//
// A hand-rolled open-addressing hash table (one Int32Array) remembers the
// lines already met. Each slot packs two things into 32 bits: the offset
// where the kept line sits after compaction (below), in the low bits, and
// the top bits of the line's hash as a tag in the remaining high bits. The
// hash picks the bucket and the tag filters probes; equality is always
// decided by comparing every byte, so hash collisions, planted or not,
// can only cost time, never correctness. Packing offset and tag into one
// word halves the table's footprint against a separate hash array, which
// matters because probes land at random in a table far larger than cache.
//
// Two walks share that table, chosen once from a sample of the file:
//  - Short lines: one fused backward scan finds the LF and hashes each
//    byte as it passes, so the bytes are touched once and there is no
//    per-line library call.
//  - Long lines (sampled average over 48 bytes): a native lastIndexOf
//    finds the LF and the hash consumes four bytes per step, so a line of
//    hundreds of bytes costs a quarter of the loop iterations. Every byte
//    still feeds the hash; sampling only some bytes would cluster lines
//    that agree at both ends into one bucket chain.
//
// Kept lines are compacted in place towards the end of the input buffer.
// Walking backwards, the kept suffix already sits exactly where it belongs
// until the first duplicate is skipped; after that each kept line is moved
// right over the bytes of duplicates already passed (a short line by a
// backward byte loop, which is safe for the overlapping move, a long one
// by Buffer.copy). The write position can never overtake the line being
// copied, because the kept bytes from any point to the end of the file
// never exceed the bytes from that point to the end of the file. A slot
// stores the compacted offset, not the original one, because compaction
// moves the bytes and later comparisons must read the moved copy. The
// answer is then one subarray of the buffer, written with a single write:
// no output allocation and no per-line strings anywhere.
//
// One more shortcut: a line equal to the line just processed (a run of
// repeats) is recognised against the previous line's kept copy without a
// table probe.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const inDir = process.env.MAKEFUN_INPUT_DIR || "/input";
const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
const name = readdirSync(inDir)[0];
const id = name.endsWith(".in") ? name.slice(0, -3) : name;

let buf = readFileSync(inDir + "/" + name);
if (buf.length === 0) {
  writeFileSync(outDir + "/" + id + ".out", buf);
  process.exit(0);
}
if (buf[buf.length - 1] !== 10) {
  // The brief promises one trailing LF; repair rather than fail if absent.
  buf = Buffer.concat([buf, Buffer.from([10])]);
}
const n = buf.length;

// Sample the head of the file: count LFs to estimate the line count (for
// the table size) and the average line length (for the choice of walk).
const sample = n < 65536 ? n : 65536;
let sampleLines = 0;
for (let i = 0; i < sample; i++) if (buf[i] === 10) sampleLines++;
const estLines = sampleLines > 0 ? (sampleLines * n) / sample : n / 8;
const longLines = sampleLines > 0 && sample / sampleLines > 48;

// Power-of-two table with headroom over the estimated line count. It
// grows (rehashing from the kept lines' bytes) if the estimate or the
// distinct-line ratio turns out far off, so sizing is only about speed.
let cap = 1024;
while (cap < estLines * 1.4 && cap < 4194304) cap <<= 1;
let mask = cap - 1;
let table = new Int32Array(cap);
let used = 0;

// Slot packing: low bits hold offset + 1 (0 marks an empty slot), the
// remaining high bits hold the top of the hash as a tag.
const offBits = 32 - Math.clz32(n);
const offMask = (1 << offBits) - 1;
const tagMask = ~offMask;

// Hash of a kept line, recomputed only when the table grows. Must match
// the hash the active walk computes for the same bytes.
function hashKept(start) {
  let end = start;
  while (buf[end] !== 10) end++;
  const len = end - start;
  let h;
  if (longLines) {
    h = (0x811c9dc5 ^ len) | 0;
    let i = start;
    const end4 = start + (len & ~3);
    for (; i < end4; i += 4) {
      const w =
        buf[i] | (buf[i + 1] << 8) | (buf[i + 2] << 16) | (buf[i + 3] << 24);
      h = Math.imul(h ^ w, 0x01000193);
    }
    for (; i < end; i++) h = Math.imul(h ^ buf[i], 0x01000193);
  } else {
    h = 0x811c9dc5 | 0;
    for (let i = end - 1; i >= start; i--) {
      h = Math.imul(h ^ buf[i], 0x01000193);
    }
    h ^= len;
  }
  h ^= h >>> 16;
  return h;
}

function grow() {
  const old = table;
  cap <<= 1;
  mask = cap - 1;
  table = new Int32Array(cap);
  for (let i = 0; i < old.length; i++) {
    const e = old[i];
    if (e === 0) continue;
    let slot = hashKept((e & offMask) - 1) & mask;
    while (table[slot] !== 0) slot = (slot + 1) & mask;
    table[slot] = e;
  }
}

let writePos = n;
let pos = n; // one past the LF ending the current line
let prevHash = 0;
let prevSurvivor = -1; // compacted offset of the previous line's kept copy
while (pos > 0) {
  let start;
  let len;
  let h;
  if (longLines) {
    // pos - 2 is the last byte before this line's LF; at pos 1 (a lone
    // empty first line) that is -1, which lastIndexOf reads as "from the
    // end", so that case is spelled out.
    const prevLf = pos > 1 ? buf.lastIndexOf(10, pos - 2) : -1;
    start = prevLf + 1;
    len = pos - 1 - start;
    h = (0x811c9dc5 ^ len) | 0;
    let i = start;
    const end4 = start + (len & ~3);
    for (; i < end4; i += 4) {
      const w =
        buf[i] | (buf[i + 1] << 8) | (buf[i + 2] << 16) | (buf[i + 3] << 24);
      h = Math.imul(h ^ w, 0x01000193);
    }
    for (; i < start + len; i++) h = Math.imul(h ^ buf[i], 0x01000193);
  } else {
    h = 0x811c9dc5 | 0;
    let i = pos - 2;
    while (i >= 0 && buf[i] !== 10) {
      h = Math.imul(h ^ buf[i], 0x01000193);
      i--;
    }
    start = i + 1;
    len = pos - 1 - start;
    h ^= len;
  }
  h ^= h >>> 16;

  let duplicate = false;
  let slot = -1;
  if (h === prevHash && prevSurvivor >= 0) {
    // Same hash as the previous line: compare against its kept copy. Both
    // lines end at their LF, so the walk stops at the first differing
    // byte or when both reach LF together.
    let j = 0;
    for (;;) {
      const x = buf[prevSurvivor + j];
      if (x !== buf[start + j]) break;
      if (x === 10) {
        duplicate = true;
        break;
      }
      j++;
    }
  }
  if (!duplicate) {
    slot = h & mask;
    const tag = h & tagMask;
    for (;;) {
      const e = table[slot];
      if (e === 0) break;
      if ((e & tagMask) === tag) {
        const cand = (e & offMask) - 1;
        let j = 0;
        let equal = false;
        for (;;) {
          const x = buf[cand + j];
          if (x !== buf[start + j]) break;
          if (x === 10) {
            equal = true;
            break;
          }
          j++;
        }
        if (equal) {
          duplicate = true;
          prevSurvivor = cand;
          break;
        }
      }
      slot = (slot + 1) & mask;
    }
  }

  if (!duplicate) {
    writePos -= len + 1;
    if (writePos !== start) {
      if (len <= 32) {
        for (let j = len; j >= 0; j--) buf[writePos + j] = buf[start + j];
      } else {
        buf.copy(buf, writePos, start, pos);
      }
    }
    table[slot] = (h & tagMask) | (writePos + 1);
    used++;
    prevSurvivor = writePos;
    if (used > cap * 0.85) grow();
  }
  prevHash = h;
  pos = start;
}

writeFileSync(outDir + "/" + id + ".out", buf.subarray(writePos));
