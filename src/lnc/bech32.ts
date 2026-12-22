/** bech32 (BIP-173): serve per i link "lnurl1…" e per leggere le fatture BOLT11. */
/* eslint-disable no-bitwise -- il checksum bech32 lavora sui bit */
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

function polymod(values: number[]): number {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk;
}

function expandHrp(hrp: string): number[] {
  const codes = [...hrp].map(c => c.charCodeAt(0));
  return [...codes.map(c => c >> 5), 0, ...codes.map(c => c & 31)];
}

/** Prefisso e dati (gruppi di 5 bit, senza checksum); null se la stringa non è un bech32 valido. */
export function decodeBech32(text: string): {hrp: string; words: number[]} | null {
  const str = text.toLowerCase();
  const pos = str.lastIndexOf('1');
  if (pos < 1) return null;
  const hrp = str.slice(0, pos);
  const words: number[] = [];
  for (const ch of str.slice(pos + 1)) {
    const v = CHARSET.indexOf(ch);
    if (v < 0) return null;
    words.push(v);
  }
  if (words.length < 6 || polymod([...expandHrp(hrp), ...words]) !== 1) return null;
  return {hrp, words: words.slice(0, -6)};
}

/** Testo -> bech32 con quel prefisso (LNURL non ha il limite di 90 caratteri). */
export function encodeBech32(hrp: string, text: string): string {
  const words: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const part of encodeURIComponent(text).match(/%[0-9A-F]{2}|./g) ?? []) {
    acc = ((acc << 8) | (part.length === 3 ? parseInt(part.slice(1), 16) : part.charCodeAt(0))) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      words.push((acc >> bits) & 31);
    }
  }
  if (bits) words.push((acc << (5 - bits)) & 31);
  const check = polymod([...expandHrp(hrp), ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  for (let i = 5; i >= 0; i--) words.push((check >>> (5 * i)) & 31);
  return `${hrp}1${words.map(w => CHARSET[w]).join('')}`;
}

/** Da gruppi di 5 bit a byte; i bit che avanzano alla fine sono riempimento. */
export function wordsToBytes(words: number[]): number[] {
  let acc = 0;
  let bits = 0;
  const bytes: number[] = [];
  for (const v of words) {
    acc = ((acc << 5) | v) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((acc >> bits) & 0xff);
    }
  }
  return bytes;
}
/* eslint-enable no-bitwise */

export const bytesToHex = (bytes: number[]) => bytes.map(b => b.toString(16).padStart(2, '0')).join('');

/** Byte UTF-8 -> testo; null se la codifica è rotta. */
export function bytesToText(bytes: number[]): string | null {
  try {
    return decodeURIComponent(bytes.map(b => '%' + b.toString(16).padStart(2, '0')).join(''));
  } catch {
    return null;
  }
}
