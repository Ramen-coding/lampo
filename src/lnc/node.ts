import {NativeEventEmitter, NativeModules} from 'react-native';
import LNC, {snakeKeysToCamel} from '@lightninglabs/lnc-rn';
import {SecureCredentialStore} from './credentialStore';
import * as demo from './demoNode';
import * as nwc from './nwc';
import {NwcStore} from './nwcStore';
import {NOT_CONNECTED, NO_ANSWER, failureText, isTransportError, nodeErrorText} from './errors';
import {decodeBolt11} from './bolt11';
import {HISTORY_PAGE, HistoryItem, HistoryReader, cleanDescription, invoiceDescription, newestFirst} from './history';

/**
 * Unico punto di contatto con il nodo. Le schermate non sanno se dietro c'è LNC o NWC:
 * ogni funzione qui sotto parla con il profilo attivo. NWC sta in nwc.ts, il resto è LNC.
 *
 * Come funziona lnc-rn (verificato sul sorgente 0.3.2-alpha):
 * - connect() non lancia: restituisce una stringa d'errore ('' se ok);
 * - gli stream NON usano callback: subscribe() restituisce il nome del metodo
 *   e i messaggi arrivano come eventi NativeEventEmitter con quel nome,
 *   con il JSON grezzo in event.result (un testo non-JSON è un errore);
 * - le risposte usano camelCase e gli int64 sono stringhe;
 * - isConnected() dice solo che un collegamento è stato aperto, NON che è ancora vivo:
 *   dopo una sospensione di iOS o un cambio di rete resta true. L'unica prova è una risposta;
 * - le richieste non hanno scadenza e, se il collegamento manca, non rispondono mai:
 *   per questo passano tutte da rpc(), che ne mette una.
 */

// Hermes espone btoa, ma i tipi di RN non lo dichiarano.
declare function btoa(data: string): string;

/** lnc: collegamento diretto al nodo. nwc: Nostr Wallet Connect, per l'uso di tutti i giorni. */
export type Profile = 'lnc' | 'nwc';

let profile: Profile = 'lnc';

/** Cambia profilo. Quello che si lascia si stacca, ma resta abbinato. */
export function setProfile(next: Profile) {
  if (next === profile) return;
  if (profile === 'nwc') nwc.disconnect();
  else pauseLnc();
  profile = next;
}

let lnc: LNC | null = null;

/** Modalità demo: nodo fittizio al posto di LNC, per vedere l'app senza un nodo vero. */
let demoMode = false;
export function startDemo() {
  disconnect();
  demoMode = true;
}
/** Il profilo attivo è il nodo fittizio. */
export function isDemo() {
  return demoMode && profile === 'lnc';
}
/** Il nodo fittizio c'è, anche se adesso è attivo NWC. */
export function hasDemo() {
  return demoMode;
}
let emitter: NativeEventEmitter | null = null;

const CONNECT_TIMEOUT_MS = 45_000;
/** Riconnessione: dopo una caduta la mailbox può risultare "non trovata" finché il nodo non la riapre. */
const NOT_FOUND_GRACE_MS = 15_000;
/** Un tentativo ancora aperto nel client Go si riusa per questo tempo, invece di affiancarne un altro. */
const REDIAL_AFTER_MS = 60_000;
/** Attesa massima di una risposta del nodo. */
const RPC_TIMEOUT_MS = 20_000;
/** Lo storico porta con sé ogni tentativo di ogni pagamento: con quelli grossi pesa. */
const HISTORY_TIMEOUT_MS = 45_000;
const POLL_TIMEOUT_MS = 8_000;

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

function events(): NativeEventEmitter {
  if (!emitter) {
    emitter = new NativeEventEmitter(NativeModules.LncModule);
  }
  return emitter;
}

async function isUp(client: LNC): Promise<boolean> {
  try {
    return !!(await client.isConnected());
  } catch {
    return false;
  }
}

/** Collegamento in corso: chi lo chiede nel frattempo aspetta lo stesso. */
let connecting: Promise<void> | null = null;
/** Ultima connectServer lanciata e non ancora riuscita: il client Go continua a provarci da solo. */
let pendingDial: {client: LNC; at: number} | null = null;
/** Cambia quando si lascia il profilo LNC: i tentativi in corso si fermano. */
let lncTurn = 0;

function pauseLnc() {
  lncTurn++;
  connecting = null;
  try {
    lnc?.disconnect();
  } catch {
    // già chiusa
  }
}

/**
 * Collega il nodo. Con `force` rifà il collegamento anche se risulta attivo:
 * serve quando la connessione sembra viva ma il nodo non risponde più
 * (per esempio dopo un cambio di rete).
 */
export function connect(store: SecureCredentialStore | NwcStore, force = false): Promise<void> {
  if (profile === 'nwc') return nwc.connect(store as NwcStore, force);
  return connectLnc(store as SecureCredentialStore, force);
}

function connectLnc(store: SecureCredentialStore, force: boolean): Promise<void> {
  if (demoMode) return demo.connect();
  if (connecting) return connecting;
  const run: Promise<void> = openConnection(store, force).finally(() => {
    if (connecting === run) connecting = null;
  });
  connecting = run;
  return run;
}

async function openConnection(store: SecureCredentialStore, force: boolean): Promise<void> {
  const turn = lncTurn;
  if (!force && lnc && (await isUp(lnc))) {
    return;
  }
  // Con un credentialStore personalizzato lnc-rn ignora serverHost del config:
  // il default lo garantisce lo store stesso.
  const previous = lnc;
  if (previous && previous.credentials === store) {
    // Collegamento da rifare: chiusura pulita prima di riaprirlo, così il client Go
    // non resta a metà handshake.
    if (await isUp(previous)) {
      pendingDial = null; // l'ultimo tentativo era riuscito: ne serve uno nuovo
      try {
        previous.disconnect();
      } catch {
        // già chiusa
      }
      // La chiusura non è immediata: senza attendere, il controllo qui sotto vedrebbe
      // ancora "collegato" e darebbe per buona la connessione vecchia.
      for (let i = 0; i < 10 && (await isUp(previous)); i++) {
        await sleep(200);
      }
    }
  } else {
    lnc = new LNC({credentialStore: store});
  }

  // Se intanto l'app scollega il nodo (o ne abbina un altro) questo tentativo si ferma.
  const client = lnc;
  if (!client || turn !== lncTurn) throw new Error(NOT_CONNECTED);

  if (pendingDial?.client !== client || Date.now() - pendingDial.at > REDIAL_AFTER_MS) {
    pendingDial = {client, at: Date.now()};
    const error = await client.connect();
    if (error) {
      pendingDial = null;
      throw new Error(connectErrorText(String(error)));
    }
  }

  const start = Date.now();
  // Già abbinato: "sessione non trovata" può essere passeggero. Al primo abbinamento è definitivo.
  const grace = store.remoteKey ? NOT_FOUND_GRACE_MS : 0;
  let lastStatus = '';
  while (!(await isUp(client))) {
    if (lnc !== client || turn !== lncTurn) throw new Error(NOT_CONNECTED);
    lastStatus = await statusOf(client);
    if (/not found/i.test(lastStatus) && Date.now() - start >= grace) {
      throw new Error(connectErrorText(lastStatus));
    }
    if (Date.now() - start > CONNECT_TIMEOUT_MS) {
      throw new Error(
        'Il nodo non risponde. Controlla che Lightning Terminal sia attivo' +
          (lastStatus ? ` (stato: ${lastStatus}).` : '.'),
      );
    }
    await sleep(300);
  }
  if (pendingDial?.client === client) pendingDial = null;
}

async function statusOf(client: LNC): Promise<string> {
  try {
    return String((await client.status()) ?? '');
  } catch {
    return '';
  }
}

function connectErrorText(raw: string): string {
  if (/expired/i.test(raw)) {
    return 'La sessione LNC è scaduta. Creane una nuova in Lightning Terminal.';
  }
  if (/not found|revoked/i.test(raw)) {
    return `Sessione non trovata: la frase è già stata usata o la sessione è stata revocata. Creane una nuova. (${raw})`;
  }
  if (/pairing|phrase|mnemonic/i.test(raw)) {
    return `Frase di abbinamento non valida o già usata. (${raw})`;
  }
  return `Collegamento non riuscito: ${raw}`;
}

/** Un collegamento è stato aperto. Non garantisce che il nodo risponda ancora (vedi in alto). */
export async function isConnected(): Promise<boolean> {
  if (profile === 'nwc') return nwc.isStarted();
  return demoMode || (!!lnc && (await isUp(lnc)));
}

/** Scollega il profilo attivo. */
export function disconnect() {
  if (profile === 'nwc') {
    nwc.disconnect();
    return;
  }
  demoMode = false;
  try {
    lnc?.disconnect();
  } finally {
    lnc = null;
    connecting = null;
    pendingDial = null;
  }
}

/**
 * Di ritorno dal background: true se il profilo può ripartire subito con un collegamento nuovo.
 * Con NWC riaprire costa un attimo; con LNC si prova prima quello che c'è.
 */
export function dropStale(): boolean {
  if (profile !== 'nwc') return false;
  nwc.dropStale();
  return true;
}

/** Avvisa quando arriva o parte un pagamento (solo NWC, se il servizio lo prevede). */
export const onActivity = nwc.onActivity;

/** Lightning Address del profilo attivo, oppure ''. */
export async function readAddress(): Promise<string> {
  return profile === 'nwc' ? nwc.readAddress() : '';
}

/** Una richiesta al nodo, con scadenza ed errori leggibili. */
async function rpc(call: (lnd: LNC['lnd']) => Promise<unknown>, timeoutMs = RPC_TIMEOUT_MS): Promise<any> {
  const client = lnc;
  if (!client) throw new Error(NOT_CONNECTED);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(NO_ANSWER)), timeoutMs);
  });
  try {
    const res = await Promise.race([call(client.lnd), expired]);
    // Risposta arrivata dopo aver scollegato il nodo: non riguarda più l'app.
    if (lnc !== client) throw new Error(NOT_CONNECTED);
    return res;
  } catch (e: any) {
    throw new Error(nodeErrorText(String(e?.message ?? e)));
  } finally {
    clearTimeout(timer);
  }
}

/** Saldo spendibile in Lightning (lato locale dei canali), in sat. */
export async function getBalanceSat(timeoutMs = RPC_TIMEOUT_MS): Promise<number> {
  if (profile === 'nwc') return nwc.getBalanceSat(timeoutMs);
  if (demoMode) return demo.getBalanceSat();
  const res = await rpc(lnd => lnd.lightning.channelBalance({}), timeoutMs);
  return Number(res?.localBalance?.sat ?? 0);
}

export type DecodedInvoice = {
  paymentRequest: string;
  paymentHash: string; // hex
  amountSat: number; // 0 = importo libero
  description: string;
  expiresAt: number; // ms epoch
};

export function normalizeInvoice(input: string): string {
  return input.trim().replace(/^lightning:/i, '').toLowerCase();
}

/** Legge un importo digitato: tiene solo le cifre. */
export function parseAmount(text: string): number {
  return Number(text.replace(/\D/g, '')) || 0;
}

export async function decodeInvoice(raw: string): Promise<DecodedInvoice> {
  const paymentRequest = normalizeInvoice(raw);
  if (!paymentRequest.startsWith('ln')) {
    throw new Error('Questo non è una fattura Lightning.');
  }
  if (profile === 'nwc') return decodeBolt11(paymentRequest);
  if (demoMode) return demo.decodeInvoice(paymentRequest);
  const res = await rpc(lnd => lnd.lightning.decodePayReq({payReq: paymentRequest}));
  return {
    paymentRequest,
    paymentHash: String(res.paymentHash ?? ''),
    // Dai millisatoshi, per eccesso: una fattura da meno di 1 sat non è "a importo libero".
    amountSat: Math.ceil(Number(res.numMsat ?? 0) / 1000) || Number(res.numSatoshis ?? 0),
    description: res.description ?? '',
    expiresAt: (Number(res.timestamp) + Number(res.expiry)) * 1000,
  };
}

/**
 * Politica di invio: commissioni libere e massima frammentazione (MPP),
 * per avere la massima probabilità che il pagamento vada a buon fine.
 *
 * Attenzione: in LND feeLimitSat = 0 significa "solo route a commissione zero",
 * quindi "fee libere" si ottiene con un tetto molto alto, non con 0.
 */
const FEE_LIMIT_SAT = '100000000'; // 1 BTC: in pratica nessun limite
const MAX_PARTS = 128; // frammenti massimi per pagamento (default RPC di LND: 1)
/**
 * Tempo massimo in cui LND continua a provare strade e frazionamenti.
 * Per i pagamenti grossi serve più tempo: più parti, più tentativi.
 */
export type PayMode = 'normal' | 'big';
export const PAYMENT_TIMEOUT_S: Record<PayMode, number> = {normal: 60, big: 300};

const SEND_EVENT = 'routerrpc.Router.SendPaymentV2';
const TRACK_EVENT = 'routerrpc.Router.TrackPaymentV2';

/**
 * 'unknown': il telefono non è riuscito a sapere com'è finita. NON vuol dire fallito:
 * il pagamento può essere riuscito o essere ancora in corso sul nodo.
 */
export type PayResult =
  // feeSat null: il servizio NWC non dice quanto è costato.
  {kind: 'paid'; feeSat: number | null} | {kind: 'unknown'};

let paying = false;

/** C'è un pagamento in corso: non è il momento di rifare il collegamento per niente. */
export function isPaying(): boolean {
  return paying;
}

export async function payInvoice(
  inv: DecodedInvoice,
  amountSat: number,
  mode: PayMode = 'normal',
): Promise<PayResult> {
  if (isDemo()) return demo.payInvoice(inv, amountSat);
  if (paying) throw new Error('C’è già un pagamento in corso.');
  paying = true;
  try {
    if (profile === 'nwc') return await nwc.payInvoice(inv, amountSat);
    return await sendAndFollow(inv, amountSat, PAYMENT_TIMEOUT_S[mode]);
  } finally {
    paying = false;
  }
}

/** Ogni quanto si chiede al nodo a che punto è il pagamento. */
const CHECK_ALIVE_MS = 20_000; // stream attivo: solo un controllo di sicurezza
const CHECK_LOST_MS = 3_000; // stream caduto: si cerca subito l'esito
const CHECK_IN_FLIGHT_MS = 15_000; // stream caduto, ma il nodo dice che è in corso
/** Risposte "mai avviato" di fila, a stream caduto, prima di dire che non è partito. */
const MISSING_LIMIT = 4;
/** Controlli in più, a tempo scaduto, se il nodo non ha ancora risposto. */
const EXTRA_CHECKS = 5;

const isFinal = (p: any) => p?.status === 'SUCCEEDED' || p?.status === 'FAILED';

/**
 * Invia e segue il pagamento fino all'esito.
 *
 * LND porta avanti il pagamento da solo anche se il telefono perde il collegamento
 * (app in background, cambio di rete). Quindi se lo stream cade non si dice "fallito":
 * si chiede al nodo l'esito di quel pagamento. Con un indirizzo nome@dominio ogni
 * tentativo usa una fattura nuova, e riprovare a vuoto pagherebbe due volte.
 */
async function sendAndFollow(inv: DecodedInvoice, amountSat: number, timeoutS: number): Promise<PayResult> {
  const client = lnc;
  if (!client || !(await isUp(client))) throw new Error(NOT_CONNECTED);

  const request: any = {
    paymentRequest: inv.paymentRequest,
    timeoutSeconds: timeoutS,
    feeLimitSat: FEE_LIMIT_SAT,
    maxParts: MAX_PARTS,
    noInflightUpdates: true,
  };
  if (inv.amountSat === 0) {
    request.amt = String(amountSat);
  }

  let final: any = null; // esito arrivato da uno stream
  let streamError = ''; // lo stream di invio si è chiuso senza un esito
  let wake = () => {};

  // LND ha risposto di no (fattura scaduta, già pagata…): diverso da un collegamento caduto.
  const rejected = () => streamError !== '' && !isTransportError(streamError);
  const conclude = (p: any): PayResult => {
    // Un FAILED di un tentativo precedente con la stessa fattura: vale il rifiuto di adesso.
    if (p.status === 'FAILED' && rejected()) throw new Error(nodeErrorText(streamError));
    return outcome(p);
  };

  // Gli eventi di tutti i pagamenti arrivano con lo stesso nome: filtriamo per paymentHash.
  const onEvent = (event: any, isSend: boolean) => {
    const p = parseEvent(event);
    if (!p) {
      if (isSend) streamError = streamError || String(event.result || 'EOF');
    } else if (p.paymentHash === inv.paymentHash && isFinal(p)) {
      final = p;
    } else {
      return;
    }
    wake();
  };
  const subs = [
    events().addListener(SEND_EVENT, (e: any) => onEvent(e, true)),
    events().addListener(TRACK_EVENT, (e: any) => onEvent(e, false)),
  ];

  /** Aspetta, ma si sveglia appena c'è un esito o quando cade lo stream di invio. */
  const pause = (ms: number) => {
    const wasLost = streamError !== '';
    return new Promise<void>(resolve => {
      const timer = setTimeout(resolve, ms);
      wake = () => {
        if (!final && (wasLost || !streamError)) return;
        clearTimeout(timer);
        resolve();
      };
      wake();
    });
  };

  try {
    client.lnd.router.sendPaymentV2(request);

    const deadline = Date.now() + (timeoutS + 30) * 1000;
    let inFlight = false;
    let missing = 0;
    let unreachable = 0;
    // Tornando nell'app dopo molti minuti il tempo è già passato: prima di dire "non si sa"
    // si aspetta comunque che il nodo risponda.
    let extra = EXTRA_CHECKS;
    while (Date.now() < deadline || extra-- > 0) {
      const late = Date.now() >= deadline;
      await pause(late || (streamError && !inFlight) ? CHECK_LOST_MS : inFlight ? CHECK_IN_FLIGHT_MS : CHECK_ALIVE_MS);
      if (/already paid/i.test(streamError)) throw new Error(nodeErrorText(streamError));
      if (final) return conclude(final);

      let found: any;
      try {
        found = await findPayment(inv.paymentHash);
        unreachable = 0;
      } catch {
        if (final) return conclude(final);
        if (rejected()) throw new Error(nodeErrorText(streamError));
        if (lnc !== client) return {kind: 'unknown'}; // nodo scollegato dall'utente
        if (++unreachable >= 2) {
          await connectLnc(client.credentials as SecureCredentialStore, true).catch(() => {});
          unreachable = 0;
        }
        continue;
      }

      if (isFinal(found)) return conclude(found);
      inFlight = !!found;
      if (found) {
        missing = 0;
        if (late) break;
        continue;
      }
      if (rejected()) throw new Error(nodeErrorText(streamError));
      if (streamError && ++missing >= MISSING_LIMIT) {
        throw new Error('Il collegamento è caduto prima dell’invio: il pagamento non è partito. Puoi riprovare.');
      }
    }
    return {kind: 'unknown'};
  } finally {
    subs.forEach(x => x.remove());
  }
}

/** Il messaggio di uno stream; null se non è JSON, cioè se è un errore. */
function parseEvent(event: any): any | null {
  try {
    return snakeKeysToCamel(JSON.parse(event.result));
  } catch {
    return null;
  }
}

function outcome(p: any): PayResult {
  if (p.status === 'SUCCEEDED') return {kind: 'paid', feeSat: Number(p.feeSat ?? 0)};
  throw new Error(failureText(p.failureReason));
}

/**
 * Stato attuale di un pagamento sul nodo; null se il nodo non l'ha mai avviato.
 * Si chiede per hash (TrackPaymentV2) e non dall'elenco dei pagamenti: su un nodo che ne fa
 * molti in automatico (es. ribilanciamenti) quello giusto potrebbe non essere tra gli ultimi.
 */
function findPayment(paymentHash: string): Promise<any | null> {
  return new Promise((resolve, reject) => {
    const client = lnc;
    if (!client) {
      reject(new Error(NOT_CONNECTED));
      return;
    }
    const sub = events().addListener(TRACK_EVENT, (event: any) => {
      const p = parseEvent(event);
      if (p) {
        if (p.paymentHash === paymentHash) finish(() => resolve(p));
        return;
      }
      const raw = String(event.result || 'EOF');
      if (/code = NotFound|isn't initiated/i.test(raw)) finish(() => resolve(null));
      else finish(() => reject(new Error(nodeErrorText(raw))));
    });
    const timer = setTimeout(() => finish(() => reject(new Error(NO_ANSWER))), POLL_TIMEOUT_MS);
    const finish = (fn: () => void) => {
      clearTimeout(timer);
      sub.remove();
      fn();
    };
    client.lnd.router.trackPaymentV2({paymentHash: hexToBase64(paymentHash), noInflightUpdates: false} as any);
  });
}

function hexToBase64(hex: string): string {
  const bytes = hex.match(/../g) ?? [];
  return btoa(bytes.map(b => String.fromCharCode(parseInt(b, 16))).join(''));
}

/**
 * Per un esito rimasto 'unknown': richiede al nodo com'è finita.
 * Lancia un errore solo se il nodo non risponde, cioè se l'esito resta ignoto.
 */
export async function checkPayment(inv: DecodedInvoice): Promise<PayResult | {kind: 'failed'; message: string}> {
  if (profile === 'nwc') return nwc.checkPayment(inv);
  if (demoMode) return {kind: 'unknown'};
  const p = await findPayment(inv.paymentHash);
  if (!p) return {kind: 'failed', message: 'Il pagamento non è mai partito dal nodo. Puoi riprovare.'};
  if (p.status === 'FAILED') return {kind: 'failed', message: failureText(p.failureReason)};
  return isFinal(p) ? outcome(p) : {kind: 'unknown'};
}

/** Storico dei pagamenti del profilo attivo, una pagina per volta. */
export function openHistory(): HistoryReader {
  if (profile === 'nwc') return nwc.openHistory();
  if (demoMode) return demo.openHistory();
  return openLncHistory();
}

/**
 * LND tiene pagamenti e fatture in due elenchi separati, ognuno dal più recente: si uniscono
 * mostrando solo la parte già letta in entrambi, così le pagine dopo si aggiungono in fondo.
 * Unica eccezione: una richiesta creata tempo prima e pagata dopo va al posto della sua data.
 */
function openLncHistory(): HistoryReader {
  const payments: any[] = [];
  const invoices: any[] = [];
  const next = {payments: '0', invoices: '0'}; // da dove riprende la pagina dopo; '' = finito
  /** Fin dove si è arrivati, in secondi. Finito l'elenco non limita più niente. */
  const reached = (list: any[], at: string) =>
    at === '' ? 0 : Math.min(...list.map(x => Number(x.creationDate)));
  /** L'indice da cui riprendere: LND lo restituisce anche quando non c'è altro. */
  const after = (page: any[], first: unknown) =>
    page.length < HISTORY_PAGE || !Number(first) || Number(first) === 1 ? '' : String(first);

  const loadPayments = async () => {
    const res = await rpc(
      lnd =>
        lnd.lightning.listPayments({
          includeIncomplete: true, // anche falliti e in corso
          indexOffset: next.payments,
          maxPayments: String(HISTORY_PAGE),
          reversed: true,
        }),
      HISTORY_TIMEOUT_MS,
    );
    const page: any[] = res?.payments ?? [];
    payments.push(...page);
    next.payments = after(page, res?.firstIndexOffset);
  };
  const loadInvoices = async () => {
    const res = await rpc(
      lnd =>
        lnd.lightning.listInvoices({
          indexOffset: next.invoices,
          numMaxInvoices: String(HISTORY_PAGE),
          reversed: true,
        }),
      HISTORY_TIMEOUT_MS,
    );
    const page: any[] = res?.invoices ?? [];
    invoices.push(...page);
    next.invoices = after(page, res?.firstIndexOffset);
  };

  return async () => {
    // Si va avanti sull'elenco arrivato meno lontano nel passato; all'inizio su tutti e due.
    const p = payments.length || !next.payments ? reached(payments, next.payments) : Infinity;
    const i = invoices.length || !next.invoices ? reached(invoices, next.invoices) : Infinity;
    await Promise.all([
      next.payments && p >= i ? loadPayments() : null,
      next.invoices && i >= p ? loadInvoices() : null,
    ]);

    const from = Math.max(reached(payments, next.payments), reached(invoices, next.invoices));
    // Un pagamento verso una fattura propria è un ribilanciamento dei canali, non una spesa.
    const own = new Set(invoices.map(x => String(x.paymentRequest)).filter(Boolean));
    const paidHere = new Set(payments.map(x => String(x.paymentRequest)).filter(Boolean));
    const read = (x: any) => Number(x.creationDate) >= from;
    const items = [
      ...payments.filter(x => read(x) && !own.has(x.paymentRequest) && !isProbe(x)).map(paymentItem),
      ...invoices.filter(x => read(x) && x.state === 'SETTLED' && !paidHere.has(x.paymentRequest)).map(invoiceItem),
    ];
    return {items: newestFirst(items), more: !!(next.payments || next.invoices)};
  };
}

/** Senza fattura e non riuscito: è una prova di percorso di qualche programma del nodo. */
const isProbe = (p: any) => !p.paymentRequest && p.status !== 'SUCCEEDED';

function paymentItem(p: any): HistoryItem {
  return {
    id: `out:${p.paymentHash}`,
    incoming: false,
    amountSat: Math.ceil(Number(p.valueMsat ?? 0) / 1000) || Number(p.valueSat ?? 0),
    feeSat: Number(p.feeSat ?? 0),
    description: invoiceDescription(p.paymentRequest),
    at: Number(p.creationDate) * 1000,
    state: p.status === 'SUCCEEDED' ? 'settled' : p.status === 'FAILED' ? 'failed' : 'pending',
  };
}

function invoiceItem(x: any): HistoryItem {
  return {
    id: `in:${x.addIndex}`,
    incoming: true,
    amountSat: Number(x.amtPaidSat ?? x.value ?? 0),
    feeSat: null,
    description: cleanDescription(x.memo),
    at: (Number(x.settleDate) || Number(x.creationDate)) * 1000,
    state: 'settled',
  };
}

/** rHash: base64 con LNC, hex con NWC. Serve solo a ritrovare la fattura. */
export type CreatedInvoice = {paymentRequest: string; rHash: string};

export async function createInvoice(amountSat: number, memo: string): Promise<CreatedInvoice> {
  if (profile === 'nwc') return nwc.createInvoice(amountSat, memo);
  if (demoMode) return demo.createInvoice(amountSat);
  const res = await rpc(lnd => lnd.lightning.addInvoice({value: String(amountSat), memo, expiry: '3600'}));
  return {paymentRequest: res.paymentRequest, rHash: res.rHash};
}

/**
 * Chiama onSettled quando la fattura viene pagata. Usa il polling di
 * lookupInvoice invece di uno stream: gli stream di lnc-rn non si possono
 * chiudere singolarmente e muoiono quando iOS sospende la connessione.
 * onExpired: la fattura è scaduta (LND la annulla da solo dopo un'ora).
 * Restituisce la funzione per smettere di controllare.
 */
export function watchInvoice(
  inv: CreatedInvoice,
  onSettled: (sat: number) => void,
  onExpired: () => void = () => {},
): () => void {
  if (profile === 'nwc') return nwc.watchInvoice(inv, onSettled, onExpired);
  if (demoMode) return demo.watchInvoice(inv, onSettled);
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const tick = async () => {
    if (stopped) return;
    try {
      // Con la scadenza: una risposta persa (telefono sospeso mentre si aspetta il
      // pagamento, il caso più comune) non deve fermare i controlli successivi.
      const res = await rpc(lnd => lnd.lightning.lookupInvoice({rHash: inv.rHash} as any), POLL_TIMEOUT_MS);
      if (stopped) return;
      if (res?.state === 'SETTLED') {
        stopped = true;
        onSettled(Number(res.amtPaidSat ?? res.value ?? 0));
        return;
      }
      if (res?.state === 'CANCELED') {
        stopped = true;
        onExpired();
        return;
      }
    } catch {
      // nodo momentaneamente irraggiungibile: si riprova al giro dopo
    }
    if (!stopped) timer = setTimeout(tick, 2000);
  };
  tick();

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
