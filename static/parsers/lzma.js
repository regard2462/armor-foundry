/**
 * Small LZMA1 decoder for Dagor vertex data. The stream has no stored length and is followed by
 * other data, so the caller derives the unpacked size from the first bytes, and the number of
 * bytes the stream took is returned as well.
 */

const LEN_CHOICE = 0, LEN_CHOICE2 = 1, LEN_LOW = 2, LEN_MID = 130, LEN_HIGH = 258, LEN_SIZE = 514;

/**
 * @param {Uint8Array} src 5 property bytes, then the range-coded data
 * @param {number} headSize bytes needed to find out the size
 * @param {(head: Uint8Array) => number} getSize returns the full unpacked size
 * @returns {{ data: Uint8Array, used: number }}
 */
export function decodeLzma(src, headSize, getSize) {
  const bad = () => new Error('Beschädigtes Archiv: LZMA-Daten sind fehlerhaft.');
  if (src.length < 10 || src[0] >= 225) throw bad();
  const lc = src[0] % 9;
  const lp = Math.floor(src[0] / 9) % 5;
  const pb = Math.floor(src[0] / 45);
  const lpMask = (1 << lp) - 1, pbMask = (1 << pb) - 1;

  const probs = (n) => new Uint16Array(n).fill(1024);
  const isMatch = probs(192), isRep = probs(12), isRepG0 = probs(12), isRepG1 = probs(12), isRepG2 = probs(12);
  const isRep0Long = probs(192), posSlot = probs(256), posSpec = probs(115), posAlign = probs(16);
  const lenProbs = probs(LEN_SIZE), repLenProbs = probs(LEN_SIZE), lit = probs(0x300 << (lc + lp));

  let ip = 6; // the first range coder byte is always 0
  let range = 0xffffffff, code = 0;
  for (let i = 0; i < 4; i++) code = ((code << 8) | src[ip++]) >>> 0;

  const normalize = () => {
    if (range < 0x1000000) {
      if (ip >= src.length) throw bad();
      range = (range << 8) >>> 0;
      code = ((code << 8) | src[ip++]) >>> 0;
    }
  };
  const bit = (p, i) => {
    normalize();
    const v = p[i];
    const bound = (range >>> 11) * v;
    if (code < bound) {
      range = bound;
      p[i] = v + ((2048 - v) >> 5);
      return 0;
    }
    range -= bound;
    code -= bound;
    p[i] = v - (v >> 5);
    return 1;
  };
  const tree = (p, base, bits) => {
    let m = 1;
    for (let i = 0; i < bits; i++) m = (m << 1) | bit(p, base + m);
    return m - (1 << bits);
  };
  const reverseTree = (p, base, bits) => {
    let m = 1, sym = 0;
    for (let i = 0; i < bits; i++) {
      const b = bit(p, base + m);
      m = (m << 1) | b;
      sym |= b << i;
    }
    return sym;
  };
  const length = (p, posState) => {
    if (!bit(p, LEN_CHOICE)) return 2 + tree(p, LEN_LOW + (posState << 3), 3);
    if (!bit(p, LEN_CHOICE2)) return 10 + tree(p, LEN_MID + (posState << 3), 3);
    return 18 + tree(p, LEN_HIGH, 8);
  };

  let out = new Uint8Array(Math.max(headSize + 512, 4096));
  let size = -1, pos = 0, state = 0;
  let rep0 = 0, rep1 = 0, rep2 = 0, rep3 = 0;

  while (true) {
    if (size < 0 && pos >= headSize) {
      size = getSize(out.subarray(0, pos));
      if (!(size >= headSize && size <= 0x20000000)) throw bad();
      const full = new Uint8Array(Math.max(size, pos));
      full.set(out.subarray(0, pos));
      out = full;
    }
    if (size >= 0 && pos >= size) break;

    const posState = pos & pbMask;
    if (!bit(isMatch, (state << 4) + posState)) {
      const prev = pos ? out[pos - 1] : 0;
      const base = 0x300 * (((pos & lpMask) << lc) + (prev >> (8 - lc)));
      let sym = 1;
      if (state >= 7) {
        let matchByte = out[pos - rep0 - 1];
        do {
          const mb = (matchByte >> 7) & 1;
          matchByte <<= 1;
          const b = bit(lit, base + ((1 + mb) << 8) + sym);
          sym = (sym << 1) | b;
          if (mb !== b) break;
        } while (sym < 0x100);
      }
      while (sym < 0x100) sym = (sym << 1) | bit(lit, base + sym);
      out[pos++] = sym;
      state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
      continue;
    }

    let len;
    if (bit(isRep, state)) {
      if (!pos) throw bad();
      if (!bit(isRepG0, state)) {
        if (!bit(isRep0Long, (state << 4) + posState)) {
          if (rep0 >= pos) throw bad();
          out[pos] = out[pos - rep0 - 1];
          pos++;
          state = state < 7 ? 9 : 11;
          continue;
        }
      } else {
        let dist;
        if (!bit(isRepG1, state)) dist = rep1;
        else {
          if (!bit(isRepG2, state)) dist = rep2;
          else { dist = rep3; rep3 = rep2; }
          rep2 = rep1;
        }
        rep1 = rep0;
        rep0 = dist;
      }
      len = length(repLenProbs, posState);
      state = state < 7 ? 8 : 11;
    } else {
      rep3 = rep2; rep2 = rep1; rep1 = rep0;
      len = length(lenProbs, posState);
      state = state < 7 ? 7 : 10;
      const slot = tree(posSlot, Math.min(len - 2, 3) << 6, 6);
      if (slot < 4) rep0 = slot;
      else {
        const direct = (slot >> 1) - 1;
        rep0 = ((2 | (slot & 1)) << direct) >>> 0;
        if (slot < 14) rep0 += reverseTree(posSpec, rep0 - slot, direct);
        else {
          let v = 0;
          for (let i = 0; i < direct - 4; i++) {
            normalize();
            range >>>= 1;
            v <<= 1;
            if (code >= range) { code -= range; v |= 1; }
          }
          rep0 = (rep0 + v * 16 + reverseTree(posAlign, 0, 4)) >>> 0;
        }
      }
    }
    if (rep0 >= pos) throw bad(); // also catches an end marker before the expected size
    const end = pos + len;
    if (end > out.length) {
      if (size >= 0) throw bad();
      const bigger = new Uint8Array(end + 4096);
      bigger.set(out.subarray(0, pos));
      out = bigger;
    }
    for (; pos < end; pos++) out[pos] = out[pos - rep0 - 1];
  }
  normalize();
  return { data: out.subarray(0, size), used: ip };
}
