/**
 * Riconoscimento dell'input di Invia e pagamento a Lightning Address (LNURL-pay, LUD-16).
 *
 * Flusso Lightning Address (nome@dominio):
 *  1. GET https://dominio/.well-known/lnurlp/nome  -> limiti min/max e callback
 *  2. GET callback?amount=<msat>                     -> fattura BOLT11 ("pr")
 *  3. la fattura si paga come tutte le altre, dopo aver controllato l'importo.
 */
import {bytesToText, decodeBech32, encodeBech32, wordsToBytes} from './bech32';
import {isDemo} from './node';

export type PaymentInput =
  | {kind: 'invoice'; invoice: string}
  | {kind: 'address'; address: string}
  | {kind: 'lnurl'; url: string}
  | {kind: 'unknown'};

/** "lnurl1…" -> URL in chiaro; null se la stringa non è un bech32 valido. */
export function decodeLnurl(bech: string): string | null {
  const decoded = decodeBech32(bech);
  return decoded?.hrp === 'lnurl' ? bytesToText(wordsToBytes(decoded.words)) : null;
}

/** Dove il servizio di un indirizzo nome@dominio risponde (LUD-16). */
function addressUrl(address: string): string {
  const [name, domain] = address.split('@');
  return `https://${domain}/.well-known/lnurlp/${encodeURIComponent(name)}`;
}

/**
 * Contenuto del QR per farsi pagare su un indirizzo Lightning. È un LNURL e non l'indirizzo
 * in chiaro: lo leggono anche i portafogli più vecchi. In maiuscolo il QR è meno fitto.
 */
export function addressQr(address: string): string {
  return encodeBech32('lnurl', addressUrl(address)).toUpperCase();
}

const ADDRESS_RE = /^[a-z0-9._+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

/** Capisce cosa ha incollato/scansionato l'utente. */
export function classifyInput(raw: string): PaymentInput {
  let text = raw.trim();

  // QR "bitcoin:...?lightning=lnbc..." (BIP21 unificato) o link web con "?lightning=lnurl1..."
  // (LUD-01): conta solo la parte Lightning, che può essere una fattura o un LNURL.
  if (/^(bitcoin:|https?:\/\/)/i.test(text)) {
    const m = text.match(/[?&]lightning=([^&#]+)/i);
    if (!m) return {kind: 'unknown'};
    try {
      text = decodeURIComponent(m[1]).trim();
    } catch {
      return {kind: 'unknown'};
    }
  }

  text = text.replace(/^lightning:/i, '');

  // LNURL: "lnurl1…" (bech32) oppure "lnurlp://dominio/…" (LUD-17).
  if (/^lnurl1/i.test(text)) {
    const url = decodeLnurl(text);
    return url ? {kind: 'lnurl', url} : {kind: 'unknown'};
  }
  if (/^lnurlp:\/\//i.test(text)) {
    return {kind: 'lnurl', url: `https://${text.slice('lnurlp://'.length)}`};
  }

  if (ADDRESS_RE.test(text)) return {kind: 'address', address: text.toLowerCase()};
  if (/^ln(bc|tb|bcrt)[0-9a-z]+$/i.test(text)) return {kind: 'invoice', invoice: text.toLowerCase()};
  return {kind: 'unknown'};
}

export type PayRequest = {
  address: string;
  callback: string;
  minSat: number;
  maxSat: number;
  description: string;
};

/** Solo https: su http chiunque in rete potrebbe sostituire la fattura. */
const isHttps = (url: unknown): url is string => typeof url === 'string' && /^https:\/\//i.test(url);

async function getJson(url: string): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(url, {signal: controller.signal, headers: {Accept: 'application/json'}});
    const json = await res.json();
    if (json?.status === 'ERROR') {
      throw new Error(json.reason || 'Il servizio ha rifiutato la richiesta.');
    }
    if (!res.ok) throw new Error(`Errore del servizio (${res.status}).`);
    return json;
  } catch (e: any) {
    if (e?.name === 'AbortError') throw new Error('Il servizio dell’indirizzo non risponde.');
    // Errori di rete e risposte non JSON arrivano in inglese dal sistema.
    if (e instanceof TypeError) throw new Error('Servizio dell’indirizzo non raggiungibile. Controlla la rete e il dominio.');
    if (e instanceof SyntaxError) throw new Error('Questo indirizzo non esiste o non accetta pagamenti Lightning.');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function descriptionFromMetadata(metadata: string): string {
  try {
    const entries: [string, string][] = JSON.parse(metadata);
    return entries.find(([type]) => type === 'text/plain')?.[1] ?? '';
  } catch {
    return '';
  }
}

/** Passo 1: legge i limiti e la descrizione dell'indirizzo. */
export async function resolveAddress(address: string): Promise<PayRequest> {
  if (isDemo()) {
    await new Promise<void>(r => setTimeout(r, 600));
    return {address, callback: 'demo', minSat: 1, maxSat: 1_000_000, description: `Pagamento a ${address}`};
  }
  return resolvePayUrl(addressUrl(address), address);
}

/** Passo 1 per un link LNURL: il destinatario mostrato è il dominio. */
export async function resolveLnurl(url: string): Promise<PayRequest> {
  let host = url;
  try {
    host = new URL(url).host;
  } catch {
    // URL non standard: si mostra così com'è
  }
  if (isDemo()) {
    await new Promise<void>(r => setTimeout(r, 600));
    return {address: host, callback: 'demo', minSat: 1, maxSat: 1_000_000, description: ''};
  }
  if (!isHttps(url)) throw new Error('Link LNURL non sicuro (serve https).');
  return resolvePayUrl(url, host);
}

async function resolvePayUrl(url: string, label: string): Promise<PayRequest> {
  const json = await getJson(url);
  if (json.tag === 'withdrawRequest') {
    throw new Error('Questo QR serve a prelevare, non a pagare: non ancora supportato.');
  }
  const minSat = Math.max(1, Math.ceil(Number(json.minSendable) / 1000));
  const maxSat = Math.floor(Number(json.maxSendable) / 1000);
  // La callback è l'indirizzo a cui si chiede la fattura: deve essere https come il resto.
  if (json.tag !== 'payRequest' || !isHttps(json.callback) || !(maxSat >= minSat)) {
    throw new Error('Questo destinatario non accetta pagamenti Lightning.');
  }
  return {
    address: label,
    callback: json.callback,
    minSat,
    maxSat,
    description: descriptionFromMetadata(json.metadata ?? ''),
  };
}

/** Passo 2: chiede al servizio una fattura per l'importo scelto. */
export async function fetchInvoice(req: PayRequest, amountSat: number): Promise<string> {
  if (amountSat < req.minSat || amountSat > req.maxSat) {
    throw new Error(`Importo fuori dai limiti: da ${req.minSat} a ${req.maxSat} sat.`);
  }
  if (isDemo()) {
    await new Promise<void>(r => setTimeout(r, 600));
    return `lnbc${amountSat}n1pdemoaddress`;
  }
  const sep = req.callback.includes('?') ? '&' : '?';
  const json = await getJson(`${req.callback}${sep}amount=${amountSat * 1000}`);
  if (!json.pr) throw new Error('Il servizio non ha restituito una fattura.');
  return String(json.pr).toLowerCase();
}
