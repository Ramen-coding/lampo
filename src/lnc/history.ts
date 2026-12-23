import {decodeBolt11} from './bolt11';

/** Storico dei pagamenti: la parte uguale per LNC e NWC. */

/**
 * incomplete: il servizio dice solo che la fattura è scaduta senza conferma. Non è un "fallito"
 * certo, quindi non lo si chiama così.
 */
export type HistoryState = 'settled' | 'failed' | 'pending' | 'incomplete';

export type HistoryItem = {
  id: string;
  incoming: boolean;
  amountSat: number;
  /** null: non dichiarata. */
  feeSat: number | null;
  description: string;
  at: number; // ms epoch
  state: HistoryState;
};

/** Tutto quello caricato finora, dal più recente; `more`: ce n'è ancora di più vecchio. */
export type HistoryPage = {items: HistoryItem[]; more: boolean};

/** Ogni chiamata carica una pagina in più. */
export type HistoryReader = () => Promise<HistoryPage>;

/** Pagamenti chiesti per volta: pochi, così la risposta è rapida anche con fatture lunghe. */
export const HISTORY_PAGE = 20;

export const newestFirst = (items: HistoryItem[]) => [...items].sort((a, b) => b.at - a.at);

/** Descrizione da mostrare: i dati tecnici in JSON (LNURL, zap) non dicono niente a chi legge. */
export function cleanDescription(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  return /^[[{]/.test(text) ? '' : text;
}

/** Descrizione scritta dentro una fattura; '' se manca o se la fattura non si legge. */
export function invoiceDescription(paymentRequest: unknown): string {
  if (typeof paymentRequest !== 'string' || !paymentRequest) return '';
  try {
    return cleanDescription(decodeBolt11(paymentRequest.toLowerCase()).description);
  } catch {
    return '';
  }
}
