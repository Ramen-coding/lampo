import {bytesToHex, bytesToText, decodeBech32, wordsToBytes} from './bech32';
import type {DecodedInvoice} from './node';

/**
 * Lettura di una fattura BOLT11 dentro l'app: NWC non ha un comando per farla leggere al nodo.
 *
 * Si controlla il checksum, quindi una fattura copiata male viene rifiutata; la firma la
 * verifica il nodo quando paga.
 */
const NOT_VALID = 'Fattura non valida: controlla di averla copiata per intero.';

/** Millisatoshi per unità: 1 BTC = 10^11 msat. "p" (pico) vale un decimo di msat. */
const MSAT: Record<string, number> = {'': 1e11, m: 1e8, u: 1e5, n: 100, p: 0.1};

const TIMESTAMP_WORDS = 7;
const SIGNATURE_WORDS = 104;
const HASH_WORDS = 52;
const DEFAULT_EXPIRY_S = 3600;
// Etichette dei campi: la posizione della lettera nell'alfabeto bech32.
const TAG_HASH = 1; // p
const TAG_DESCRIPTION = 13; // d
const TAG_EXPIRY = 6; // x

/** Numero da gruppi di 5 bit. Moltiplica invece di spostare i bit: la data non sta in 32 bit. */
const toNumber = (words: number[]) => words.reduce((n, w) => n * 32 + w, 0);

export function decodeBolt11(paymentRequest: string): DecodedInvoice {
  const decoded = decodeBech32(paymentRequest);
  const prefix = decoded?.hrp.match(/^ln(bcrt|bc|tbs|tb)(?:(\d+)([munp]?))?$/);
  if (!decoded || !prefix || decoded.words.length < TIMESTAMP_WORDS + SIGNATURE_WORDS) {
    throw new Error(NOT_VALID);
  }
  const [, , digits, unit = ''] = prefix;
  // Un decimo di millisatoshi non esiste: un importo così è una fattura sbagliata.
  if (unit === 'p' && !digits.endsWith('0')) throw new Error(NOT_VALID);
  const msat = digits ? Number(digits) * MSAT[unit] : 0;

  const words = decoded.words.slice(0, -SIGNATURE_WORDS);
  let paymentHash = '';
  let description = '';
  let expiryS = DEFAULT_EXPIRY_S;
  let at = TIMESTAMP_WORDS;
  while (at + 3 <= words.length) {
    const tag = words[at];
    const length = toNumber(words.slice(at + 1, at + 3));
    const data = words.slice(at + 3, at + 3 + length);
    if (data.length < length) throw new Error(NOT_VALID);
    at += 3 + length;
    // BOLT11: un hash di lunghezza diversa si salta, due hash diversi rendono nulla la fattura.
    if (tag === TAG_HASH && length === HASH_WORDS) {
      const hash = bytesToHex(wordsToBytes(data));
      if (paymentHash && paymentHash !== hash) throw new Error(NOT_VALID);
      paymentHash = hash;
    } else if (tag === TAG_DESCRIPTION && !description) description = bytesToText(wordsToBytes(data)) ?? '';
    else if (tag === TAG_EXPIRY) expiryS = toNumber(data);
  }
  if (!paymentHash) throw new Error(NOT_VALID);

  return {
    paymentRequest,
    paymentHash,
    // Per eccesso: una fattura da meno di 1 sat non è "a importo libero".
    // L'arrotondamento a 3 decimali toglie gli errori del calcolo in virgola mobile (0,1 msat).
    amountSat: Math.ceil(Number((msat / 1000).toFixed(3))),
    description,
    expiresAt: (toNumber(words.slice(0, TIMESTAMP_WORDS)) + expiryS) * 1000,
  };
}
