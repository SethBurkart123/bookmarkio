// A QR code encoder (ISO/IEC 18004) for what the app needs: byte mode, error correction M, versions 1 to 10.

// Per version: error correction codewords in each block, and how many blocks.
const ECC = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** Multiplication in GF(256), the field Reed-Solomon works in here. */
function multiply(a: number, b: number) {
  let product = 0;
  for (let i = 7; i >= 0; i--) product = (product << 1) ^ ((product >> 7) * 0x11d) ^ (((b >> i) & 1) * a);
  return product;
}

function errorCorrection(data: number[], length: number) {
  let divisor = [1];
  for (let i = 0, root = 1; i < length; i++, root = multiply(root, 2)) {
    const next = [...divisor, 0];
    divisor.forEach((c, j) => (next[j + 1]! ^= multiply(c, root)));
    divisor = next;
  }
  const remainder = Array<number>(length).fill(0);
  for (const byte of data) {
    const factor = byte ^ remainder.shift()!;
    remainder.push(0);
    for (let i = 0; i < length; i++) remainder[i]! ^= multiply(divisor[i + 1]!, factor);
  }
  return remainder;
}

/** A BCH check: value followed by its remainder, as the format and version fields carry it. */
function bch(value: number, bits: number, polynomial: number) {
  let remainder = value;
  for (let i = 0; i < bits; i++) remainder = (remainder << 1) ^ ((remainder >> (bits - 1)) * polynomial);
  return (value << bits) | remainder;
}

/** The text's codewords in the order they are drawn, and the smallest version that holds them. */
function codewords(text: string) {
  const bytes = new TextEncoder().encode(text);
  for (let version = 1; version <= 10; version++) {
    // What is left of the symbol once the finder, timing, alignment, format and version patterns have their modules.
    const alignments = Math.floor(version / 7) + 2;
    const modules = (16 * version + 128) * version + 64 - (version > 1 ? (25 * alignments - 10) * alignments - 55 : 0) - (version > 6 ? 36 : 0);
    const ecc = ECC[version - 1]!, blocks = BLOCKS[version - 1]!;
    const total = Math.floor(modules / 8), capacity = total - ecc * blocks;
    const countBits = version < 10 ? 8 : 16;
    if (4 + countBits + bytes.length * 8 > capacity * 8) continue;
    let bits = "0100" + bytes.length.toString(2).padStart(countBits, "0") + Array.from(bytes, (b) => b.toString(2).padStart(8, "0")).join("");
    bits += "0".repeat(Math.min(4, capacity * 8 - bits.length));
    const data = bits.match(/.{1,8}/g)!.map((b) => parseInt(b.padEnd(8, "0"), 2));
    for (let pad = 236; data.length < capacity; pad ^= 236 ^ 17) data.push(pad);
    // The last blocks take the leftover bytes; all blocks are then read a byte at a time.
    const short = Math.floor(capacity / blocks), longFrom = blocks - (capacity % blocks);
    const split = Array.from({ length: blocks }, (_, i) => {
      const start = i * short + Math.max(0, i - longFrom);
      return data.slice(start, start + short + (i < longFrom ? 0 : 1));
    });
    const checks = split.map((block) => errorCorrection(block, ecc));
    const interleave = (lists: number[][]) => Array.from({ length: Math.max(...lists.map((l) => l.length)) }, (_, i) => lists.flatMap((l) => l[i] ?? [])).flat();
    return { version, words: [...interleave(split), ...interleave(checks)] };
  }
  throw new Error("Too long for a QR code");
}

/** How hard a symbol is to read: long runs, blocks, finder look-alikes and an uneven share of dark. The mask with the least wins. */
function penalty(m: boolean[][]) {
  const size = m.length;
  const lines = [...m, ...m.map((_, x) => m.map((row) => row[x]!))].map((line) => line.map(Number).join(""));
  let score = 0;
  for (const line of lines) {
    for (const [run] of line.matchAll(/0{5,}|1{5,}/g)) score += run.length - 2;
    score += 40 * [...`0000${line}0000`.matchAll(/(?=00001011101|10111010000)/g)].length;
  }
  for (let y = 1; y < size; y++)
    for (let x = 1; x < size; x++) if (m[y]![x] === m[y - 1]![x] && m[y]![x] === m[y]![x - 1] && m[y]![x] === m[y - 1]![x - 1]) score += 3;
  const dark = m.flat().filter(Boolean).length;
  return score + 10 * Math.floor(Math.abs((dark * 20) / (size * size) - 10));
}

/** The QR code of a text as rows of modules, true for dark. No quiet zone: whoever draws it leaves four modules. */
export function qr(text: string): boolean[][] {
  const { version, words } = codewords(text);
  const size = version * 4 + 17;
  const grid = () => Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const modules = grid(), fixed = grid();
  const set = (x: number, y: number, dark: boolean | number) => {
    modules[y]![x] = !!dark;
    fixed[y]![x] = true;
  };
  for (let i = 0; i < size; i++) (set(6, i, i % 2 === 0), set(i, 6, i % 2 === 0));
  // Finders with their light separators.
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]] as const)
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx, y = cy + dy, ring = Math.max(Math.abs(dx), Math.abs(dy));
        if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, ring !== 2 && ring !== 4);
      }
  if (version > 1) {
    const count = Math.floor(version / 7) + 2;
    const step = Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
    const at = [6, ...Array.from({ length: count - 1 }, (_, i) => size - 7 - (count - 2 - i) * step)];
    const last = at.length - 1;
    at.forEach((cx, i) =>
      at.forEach((cy, j) => {
        if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return; // the finders are there
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }),
    );
  }
  if (version > 6) {
    const bits = bch(version, 12, 0x1f25);
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3), b = Math.floor(i / 3);
      (set(a, b, (bits >> i) & 1), set(b, a, (bits >> i) & 1));
    }
  }
  // Both copies of the format: error correction M (00) and the mask.
  const format = (mask: number) => {
    const bits = bch(mask, 10, 0x537) ^ 0x5412;
    const bit = (i: number) => (bits >> i) & 1;
    for (let i = 0; i < 6; i++) (set(8, i, bit(i)), set(5 - i, 8, bit(i + 9)));
    (set(8, 7, bit(6)), set(8, 8, bit(7)), set(7, 8, bit(8)));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0); // reserves its modules before the data goes around them
  // Data runs up and down in two-module columns from the right, skipping the vertical timing column.
  let i = 0;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const y = (right + 1) & 2 ? step : size - 1 - step;
      for (const x of [right, right - 1]) if (!fixed[y]![x]) (modules[y]![x] = !!((words[i >> 3]! >> (7 - (i & 7))) & 1), i++);
    }
  }
  const masked = MASKS.map((flips, mask) => {
    format(mask);
    return modules.map((row, y) => row.map((dark, x) => (fixed[y]![x] ? dark : dark !== flips(x, y))));
  });
  const scores = masked.map(penalty);
  return masked[scores.indexOf(Math.min(...scores))]!;
}
