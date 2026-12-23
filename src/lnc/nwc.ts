import {finalizeEvent, getPublicKey, verifyEvent} from 'nostr-tools/pure';
import * as nip04 from 'nostr-tools/nip04';
import * as nip44 from 'nostr-tools/nip44';
import {hexToBytes} from 'nostr-tools/utils';
import {decodeBolt11} from './bolt11';
import {NOT_CONNECTED, NO_ANSWER, failureText, isTransportError, nodeErrorText} from './errors';
import {HISTORY_PAGE, HistoryItem, HistoryReader, cleanDescription, invoiceDescription, newestFirst} from './history';
import {Encryption, NwcConnection, NwcStore, cleanAddress} from './nwcStore';
import type {CreatedInvoice, DecodedInvoice, PayResult} from './node';

/**
 * Nostr Wallet Connect (NIP-47), verificato sul sorgente di Alby Hub.
 *
 * L'app scrive una richiesta cifrata su uno o più relay Nostr, il servizio collegato al nodo
 * la esegue e risponde allo stesso modo. Da sapere:
 * - non c'è un aggancio da fare: aperto il relay si può chiedere subito;
 * - i relay non conservano le risposte: se il telefono è scollegato quando arriva, è persa;
 * - per questo l'esito di un pagamento si chiede anche a parte (lookup_invoice);
 * - gli importi sono in millisatoshi;
 * - commissioni e frazionamento li decide il servizio (Alby Hub: al massimo l'1%, minimo 10 sat).
 */
const INFO = 13194;
const REQUEST = 23194;
const RESPONSE = 23195;
const NOTIFICATION: Record<Encryption, number> = {nip04: 23196, nip44_v2: 23197};

const OPEN_TIMEOUT_MS = 8_000;
const INFO_TIMEOUT_MS = 5_000;
const REPLY_TIMEOUT_MS = 20_000;
const POLL_TIMEOUT_MS = 8_000;

/** Attesa dell'esito di un pagamento (Alby Hub ci prova per 50 secondi). */
const PAY_WAIT_MS = 90_000;
/** Oltre questo tempo il servizio deve ignorare la richiesta: non può pagare a sorpresa più tardi. */
const PAY_VALID_S = 60;
/** Margine per orologi non allineati, prima di dire che una richiesta scaduta non è partita. */
const CLOCK_MARGIN_S = 15;
const CHECK_ALIVE_MS = 15_000;
const CHECK_LOST_MS = 3_000;
/** Risposte "mai visto" di fila, a richiesta scaduta, prima di dire che non è partito. */
const MISSING_LIMIT = 3;
/** Controlli in più, a tempo scaduto, se il servizio non ha ancora risposto. */
const EXTRA_CHECKS = 5;

/**
 * unsent: la richiesta non è mai partita dal telefono;
 * silent: partita, ma senza risposta (può essere stata eseguita);
 * refused: il servizio ha risposto con un errore.
 */
type Failure = Error & {failure: 'unsent' | 'silent' | 'refused'; code: string};

function fail(failure: Failure['failure'], message: string, code = ''): Failure {
  return Object.assign(new Error(message), {failure, code});
}

type Pending = {
  resolve: (result: any) => void;
  reject: (error: Failure) => void;
  /** Pagamento: resta in attesa anche se cade il collegamento, la risposta può arrivare dopo. */
  keep: boolean;
  /** Relay che possono ancora accettarla. */
  relays: number;
};

const nowS = () => Math.floor(Date.now() / 1000);

class Client {
  closed = false;
  readonly activity = new Set<() => void>();
  private readonly secret: Uint8Array;
  private readonly pubkey: string;
  private sharedKey: Uint8Array | null = null;
  private sockets: WebSocket[] = [];
  private pending = new Map<string, Pending>();
  private opening: Promise<void> | null = null;
  private abortOpening: (() => void) | null = null;
  private onInfo: ((event: any) => void) | null = null;

  constructor(readonly store: NwcStore, readonly connection: NwcConnection) {
    this.secret = hexToBytes(connection.secret);
    this.pubkey = getPublicKey(this.secret);
  }

  get isOpen() {
    return this.sockets.some(ws => ws.readyState === WebSocket.OPEN);
  }

  private get encryption(): Encryption {
    return this.connection.encryption ?? 'nip44_v2';
  }

  /** Apre i relay; basta che ne risponda uno. Con `force` li riapre anche se sembrano vivi. */
  open(force = false): Promise<void> {
    if (this.closed) return Promise.reject(fail('unsent', NOT_CONNECTED));
    if (this.opening) return this.opening;
    if (this.isOpen && !force) return Promise.resolve();
    this.drop();
    const run: Promise<void> = this.dial().finally(() => {
      if (this.opening === run) this.opening = null;
    });
    this.opening = run;
    return run;
  }

  private dial(): Promise<void> {
    return new Promise((resolve, reject) => {
      const urls = this.connection.relays;
      let left = urls.length;
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        this.abortOpening = null;
        if (ok) resolve();
        else reject(fail('unsent', 'Relay Nostr non raggiungibile. Controlla la rete e riprova.'));
      };
      const timer = setTimeout(() => {
        finish(false);
        this.drop();
      }, OPEN_TIMEOUT_MS);
      this.abortOpening = () => finish(false);
      this.sockets = urls.map(url => {
        const ws = new WebSocket(url);
        ws.onopen = () => {
          this.subscribe(ws);
          finish(true);
        };
        ws.onmessage = (e: any) => this.onMessage(ws, e.data);
        ws.onclose = () => {
          this.sockets = this.sockets.filter(x => x !== ws);
          if (--left === 0) finish(false);
          // L'ultimo relay si è chiuso: le risposte in viaggio non arriveranno.
          if (!this.sockets.length) this.giveUp();
        };
        return ws;
      });
    });
  }

  /** Chiude i relay. Il collegamento resta valido: si riaprono da soli alla richiesta dopo. */
  drop() {
    this.abortOpening?.();
    this.opening = null;
    const old = this.sockets;
    this.sockets = [];
    old.forEach(ws => {
      ws.onopen = ws.onmessage = ws.onclose = null;
      try {
        ws.close();
      } catch {
        // già chiuso
      }
    });
    this.giveUp();
  }

  close() {
    this.closed = true;
    this.drop();
    this.pending.forEach(p => p.reject(fail('silent', NOT_CONNECTED)));
    this.pending.clear();
    this.activity.clear();
  }

  private giveUp() {
    this.pending.forEach((p, id) => {
      if (p.keep) return;
      this.pending.delete(id);
      p.reject(fail('silent', NO_ANSWER));
    });
  }

  private subscribe(ws: WebSocket) {
    const filter = {
      kinds: [RESPONSE, NOTIFICATION[this.encryption]],
      authors: [this.connection.walletPubkey],
      '#p': [this.pubkey],
      // Largo apposta: vale anche per i messaggi nuovi, e l'orologio del servizio può essere indietro.
      since: nowS() - 600,
    };
    ws.send(JSON.stringify(['REQ', 'lampo', filter]));
  }

  private onMessage(ws: WebSocket, data: unknown) {
    let msg: any;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (!Array.isArray(msg)) return;
    const [type, id] = msg;
    if (type === 'EVENT') this.onEvent(msg[2]);
    else if (type === 'EOSE' && id === 'info') this.onInfo?.(null);
    else if (type === 'OK' && msg[2] === false) this.onRejected(id, String(msg[3] ?? ''));
    // Il relay ha chiuso l'ascolto: da qui non arriverebbero più risposte.
    else if (type === 'CLOSED' && id === 'lampo') ws.close();
  }

  private onRejected(id: string, reason: string) {
    const p = this.pending.get(id);
    if (!p || /^duplicate/i.test(reason) || --p.relays > 0) return;
    this.pending.delete(id);
    p.reject(fail('unsent', `Il relay Nostr ha rifiutato la richiesta${reason ? ` (${reason})` : ''}.`));
  }

  private onEvent(event: any) {
    if (event?.pubkey !== this.connection.walletPubkey || !Array.isArray(event.tags)) return;
    if (event.kind === INFO) {
      if (verifyEvent(event)) this.onInfo?.(event);
      return;
    }
    if (event.kind === NOTIFICATION[this.encryption]) {
      if (verifyEvent(event)) this.activity.forEach(fn => fn());
      return;
    }
    if (event.kind !== RESPONSE) return;
    const id = event.tags.find((t: string[]) => t[0] === 'e')?.[1];
    const p = this.pending.get(id);
    // La firma copre anche a quale richiesta si risponde: senza controllarla un relay potrebbe
    // spacciare una vecchia risposta ("pagato") per quella di adesso.
    if (!p || !verifyEvent(event)) return;
    let reply: any;
    try {
      reply = JSON.parse(this.decrypt(event.content));
    } catch {
      return;
    }
    this.pending.delete(id);
    if (reply?.error) {
      const code = String(reply.error.code ?? '');
      p.reject(fail('refused', String(reply.error.message || code || 'Richiesta rifiutata.'), code));
    } else {
      p.resolve(reply?.result ?? {});
    }
  }

  private get conversationKey(): Uint8Array {
    this.sharedKey ??= nip44.getConversationKey(this.secret, this.connection.walletPubkey);
    return this.sharedKey;
  }

  private encrypt(text: string): string {
    return this.encryption === 'nip04'
      ? nip04.encrypt(this.secret, this.connection.walletPubkey, text)
      : nip44.encrypt(text, this.conversationKey);
  }

  /** Si riconosce dal formato: un servizio può rispondere con una cifratura diversa da quella chiesta. */
  private decrypt(content: string): string {
    return content.includes('?iv=')
      ? nip04.decrypt(this.secret, this.connection.walletPubkey, content)
      : nip44.decrypt(content, this.conversationKey);
  }

  /** Una richiesta al servizio. `validS`: dopo quanti secondi il servizio deve ignorarla. */
  async request(method: string, params: object, timeoutMs = REPLY_TIMEOUT_MS, validS = 0): Promise<any> {
    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.open(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(fail('unsent', NO_ANSWER)), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (this.closed) throw fail('unsent', NOT_CONNECTED);

    const tags = [['p', this.connection.walletPubkey]];
    if (this.encryption === 'nip44_v2') tags.push(['encryption', 'nip44_v2']);
    if (validS) tags.push(['expiration', String(nowS() + validS)]);
    const event = finalizeEvent(
      {kind: REQUEST, created_at: nowS(), tags, content: this.encrypt(JSON.stringify({method, params}))},
      this.secret,
    );
    const open = this.sockets.filter(ws => ws.readyState === WebSocket.OPEN);
    if (!open.length) throw fail('unsent', NOT_CONNECTED);

    return new Promise((resolve, reject) => {
      const expiry = setTimeout(() => {
        this.pending.delete(event.id);
        reject(fail('silent', NO_ANSWER));
      }, Math.max(1000, timeoutMs - (Date.now() - startedAt)));
      this.pending.set(event.id, {
        resolve: r => {
          clearTimeout(expiry);
          resolve(r);
        },
        reject: e => {
          clearTimeout(expiry);
          reject(e);
        },
        keep: validS > 0,
        relays: open.length,
      });
      const text = JSON.stringify(['EVENT', event]);
      open.forEach(ws => ws.send(text));
    });
  }

  /** Primo collegamento: quale cifratura capisce il servizio, dal suo biglietto da visita sul relay. */
  async readEncryption(): Promise<Encryption | null> {
    await this.open();
    const open = this.sockets.filter(ws => ws.readyState === WebSocket.OPEN);
    const event = await new Promise<any>(resolve => {
      let waiting = open.length;
      const timer = setTimeout(() => resolve(null), INFO_TIMEOUT_MS);
      this.onInfo = e => {
        if (!e && --waiting > 0) return; // questo relay non ce l'ha: si aspettano gli altri
        clearTimeout(timer);
        resolve(e);
      };
      const filter = {kinds: [INFO], authors: [this.connection.walletPubkey], limit: 1};
      open.forEach(ws => ws.send(JSON.stringify(['REQ', 'info', filter])));
    });
    this.onInfo = null;
    if (!event) return null;
    const supported = event.tags.find((t: string[]) => t[0] === 'encryption')?.[1] ?? '';
    return /\bnip44_v2\b/.test(supported) ? 'nip44_v2' : 'nip04';
  }
}

let client: Client | null = null;
/** Chi vuole sapere subito di un pagamento arrivato o partito. */
let listener: () => void = () => {};

function start(store: NwcStore): Client {
  const connection = store.connection;
  if (!connection) throw new Error(NOT_CONNECTED);
  if (client && client.connection === connection) return client;
  client?.close();
  client = new Client(store, connection);
  client.activity.add(() => listener());
  return client;
}

/** Il profilo è attivo. I relay si aprono da soli quando serve: non dice che siano aperti adesso. */
export function isStarted(): boolean {
  return client !== null;
}

export function onActivity(fn: () => void) {
  listener = fn;
}

export function disconnect() {
  client?.close();
  client = null;
}

/**
 * Di ritorno dal background iOS ha chiuso i collegamenti, ma sembrano ancora aperti:
 * si buttano via, così la prossima richiesta ne apre subito di nuovi.
 */
export function dropStale() {
  client?.drop();
}

export async function connect(store: NwcStore, force = false): Promise<void> {
  if (!store.connection?.encryption) {
    await firstContact(store);
    return;
  }
  await start(store).open(force);
}

/**
 * Primo collegamento: si concorda la cifratura e si controlla che il servizio risponda e
 * lasci leggere il saldo, senza il quale Lampo non saprebbe se è collegato.
 */
async function firstContact(store: NwcStore): Promise<void> {
  const known = await start(store).readEncryption();
  // Nessun biglietto da visita: si prova la cifratura nuova e poi quella vecchia.
  const options: Encryption[] = known ? [known] : ['nip44_v2', 'nip04'];
  const c = start(store);
  for (const encryption of options) {
    store.update({encryption});
    // Gli avvisi del servizio hanno un tipo diverso per cifratura: si riapre l'ascolto giusto.
    if (encryption === 'nip04') c.drop();
    try {
      await c.request('get_balance', {}, known ? REPLY_TIMEOUT_MS : POLL_TIMEOUT_MS);
      return;
    } catch (e: any) {
      const last = encryption === options[options.length - 1];
      if (e.failure === 'silent' && !last) continue;
      if (e.failure === 'silent') {
        throw new Error(
          'Il servizio NWC non risponde. Controlla che sia acceso e che questo collegamento non sia stato revocato.',
        );
      }
      if (/RESTRICTED|NOT_IMPLEMENTED/.test(e.code)) {
        throw new Error('Questo collegamento non lascia leggere il saldo. Creane uno nuovo con quel permesso attivo.');
      }
      throw new Error(errorText(e));
    }
  }
}

/** L'indirizzo Lightning del portafoglio: può essere stato aggiunto o cambiato nel servizio. */
export async function readAddress(): Promise<string> {
  const c = client;
  if (!c) return '';
  try {
    const info = await c.request('get_info', {}, REPLY_TIMEOUT_MS);
    const address = cleanAddress(info?.lud16);
    if (address && client === c && address !== c.connection.address) c.store.update({address});
  } catch {
    // senza risposta o senza permesso: resta quello che c'era nel codice
  }
  return client === c ? c.connection.address : '';
}

function errorText(e: Failure): string {
  if (e.failure !== 'refused') return e.message;
  switch (e.code) {
    case 'INSUFFICIENT_BALANCE':
      return 'Saldo insufficiente, contando anche le commissioni.';
    case 'QUOTA_EXCEEDED':
      return 'Superato il limite di spesa impostato per questo collegamento NWC.';
    case 'RESTRICTED':
      return 'Questo collegamento NWC non ha il permesso per questa operazione.';
    case 'UNAUTHORIZED':
    case 'EXPIRED':
      return 'Questo collegamento NWC è scaduto o è stato revocato. Creane uno nuovo.';
    case 'NOT_IMPLEMENTED':
      return 'Il servizio NWC non prevede questa operazione.';
    case 'RATE_LIMITED':
      return 'Troppe richieste in poco tempo. Aspetta qualche secondo.';
  }
  const reason = e.message.match(/FAILURE_REASON_\w+/)?.[0];
  if (reason) return failureText(reason);
  if (/failed recently/i.test(e.message)) return 'Tentativo appena fallito. Aspetta qualche secondo e riprova.';
  return nodeErrorText(e.message);
}

async function ask(method: string, params: object, timeoutMs?: number): Promise<any> {
  if (!client) throw new Error(NOT_CONNECTED);
  try {
    return await client.request(method, params, timeoutMs);
  } catch (e: any) {
    throw e.failure ? new Error(errorText(e)) : e;
  }
}

export async function getBalanceSat(timeoutMs?: number): Promise<number> {
  const res = await ask('get_balance', {}, timeoutMs);
  const msat = Number(res?.balance);
  if (!Number.isFinite(msat)) throw new Error(NO_ANSWER);
  return Math.floor(msat / 1000);
}

type Lookup = {state: 'settled' | 'failed' | 'expired' | 'pending'; incoming: boolean; amountSat: number; feeSat: number | null};

/** Una fattura, pagata o ricevuta, come la vede il servizio; null se non la conosce. */
async function lookup(c: Client, paymentHash: string): Promise<Lookup | null> {
  let tx: any;
  try {
    tx = await c.request('lookup_invoice', {payment_hash: paymentHash}, POLL_TIMEOUT_MS);
  } catch (e: any) {
    if (e.failure === 'refused' && (e.code === 'NOT_FOUND' || /not found/i.test(e.message))) return null;
    throw e;
  }
  return {
    state: stateOf(tx),
    incoming: tx.type === 'incoming',
    amountSat: Math.floor(Number(tx.amount ?? 0) / 1000),
    feeSat: feeOf(tx),
  };
}

/** I servizi più vecchi non mandano "state": lì vale la data di pagamento. */
function stateOf(tx: any): Lookup['state'] {
  const state = String(tx.state ?? '').toLowerCase() || (tx.settled_at ? 'settled' : 'pending');
  return state === 'settled' || state === 'failed' || state === 'expired' ? state : 'pending';
}

const feeOf = (res: any): number | null =>
  Number.isFinite(res?.fees_paid) ? Math.floor(Number(res.fees_paid) / 1000) : null;

/** Errori che dicono con certezza che il pagamento non è partito, o che è finito male. */
const isDefinitive = (e: Failure) =>
  /^(INSUFFICIENT_BALANCE|QUOTA_EXCEEDED|RESTRICTED|UNAUTHORIZED|EXPIRED|NOT_IMPLEMENTED|RATE_LIMITED|BAD_REQUEST|UNSUPPORTED_ENCRYPTION)$/.test(
    e.code,
  ) || /FAILURE_REASON_|already (been )?paid|failed recently/i.test(e.message);

/**
 * Paga e segue il pagamento fino all'esito.
 *
 * Vale la stessa regola di LNC: una risposta persa non è un pagamento fallito. Se il telefono
 * perde il collegamento si chiede al servizio com'è finita, e finché non si sa si dice 'unknown':
 * con un indirizzo nome@dominio riprovare a vuoto pagherebbe due volte.
 */
export async function payInvoice(inv: DecodedInvoice, amountSat: number): Promise<PayResult> {
  const c = client;
  if (!c) throw new Error(NOT_CONNECTED);
  const params: any = {invoice: inv.paymentRequest};
  if (inv.amountSat === 0) params.amount = amountSat * 1000;

  let paid: any = null;
  let error: Failure | null = null;
  let wake = () => {};
  c.request('pay_invoice', params, PAY_WAIT_MS, PAY_VALID_S).then(
    res => {
      paid = res;
      wake();
    },
    e => {
      error = e;
      wake();
    },
  );
  /** Aspetta, ma si sveglia appena arriva la risposta. */
  const pause = (ms: number) =>
    new Promise<void>(resolve => {
      const timer = setTimeout(resolve, ms);
      wake = () => {
        if (!paid && (!error || error.failure === 'silent')) return;
        clearTimeout(timer);
        resolve();
      };
      wake();
    });

  const sentAt = Date.now();
  const deadline = sentAt + PAY_WAIT_MS;
  const lapsed = () => Date.now() > sentAt + (PAY_VALID_S + CLOCK_MARGIN_S) * 1000;
  let missing = 0;
  let extra = EXTRA_CHECKS;
  let checked = false; // il servizio ha già risposto con un errore: si aspetta solo tra un controllo e l'altro

  while (Date.now() < deadline || extra-- > 0) {
    if (!checked) await pause(Date.now() < deadline && c.isOpen && !missing ? CHECK_ALIVE_MS : CHECK_LOST_MS);
    else await new Promise<void>(r => setTimeout(r, CHECK_LOST_MS));

    if (paid) return {kind: 'paid', feeSat: feeOf(paid)};
    if (client !== c) return {kind: 'unknown'}; // profilo scollegato dall'utente
    const e = error as Failure | null;
    if (e?.failure === 'refused') checked = true;
    if (e && (e.failure === 'unsent' || (e.failure === 'refused' && isDefinitive(e)))) throw new Error(errorText(e));

    let tx: Lookup | null;
    try {
      tx = await lookup(c, inv.paymentHash);
    } catch (problem: any) {
      // Il servizio non dice l'esito (permesso mancante): resta solo la risposta al pagamento.
      if (problem.failure === 'refused') {
        if (e?.failure !== 'refused') continue;
        if (isUnclear(e)) return {kind: 'unknown'};
        throw new Error(errorText(e));
      }
      await c.open(true).catch(() => {});
      continue;
    }
    if (paid) return {kind: 'paid', feeSat: feeOf(paid)};
    // Fattura creata dallo stesso portafoglio: questa è l'incasso, non dice nulla del pagamento.
    if (tx?.incoming) continue;
    if (tx?.state === 'settled') return {kind: 'paid', feeSat: tx.feeSat};

    if (e?.failure === 'refused') {
      // Il servizio dice "errore" ma il pagamento risulta ancora in corso: si continua a seguirlo.
      if (tx && tx.state !== 'failed') continue;
      if (isUnclear(e)) return {kind: 'unknown'};
      throw new Error(errorText(e));
    }
    if (tx?.state === 'failed') throw new Error('Pagamento non riuscito.');
    if (tx) {
      missing = 0;
    } else if (lapsed() && ++missing >= MISSING_LIMIT) {
      throw new Error('La richiesta non è arrivata al servizio NWC: il pagamento non è partito. Puoi riprovare.');
    }
  }
  return {kind: 'unknown'};
}

/** Il servizio ha perso il contatto con il nodo mentre pagava: può essere andato a buon fine. */
const isUnclear = (e: Failure) => isTransportError(e.message) || /time(d)?[ -]?out|deadline/i.test(e.message);

/** Per un esito rimasto 'unknown': richiede al servizio com'è finita. */
export async function checkPayment(inv: DecodedInvoice): Promise<PayResult | {kind: 'failed'; message: string}> {
  if (!client) throw new Error(NOT_CONNECTED);
  let tx: Lookup | null;
  try {
    tx = await lookup(client, inv.paymentHash);
  } catch (e: any) {
    throw e.failure ? new Error(errorText(e)) : e;
  }
  if (!tx) return {kind: 'failed', message: 'Il pagamento non è mai partito dal nodo. Puoi riprovare.'};
  if (tx.incoming) return {kind: 'unknown'};
  if (tx.state === 'settled') return {kind: 'paid', feeSat: tx.feeSat};
  if (tx.state === 'failed') return {kind: 'failed', message: 'Pagamento non riuscito.'};
  return {kind: 'unknown'};
}

/** Righe per richiesta: una risposta Nostr non può superare i 64 KB, e certe righe sono lunghe. */
const HISTORY_CHUNK = HISTORY_PAGE / 2;

/**
 * Storico dei pagamenti. `unpaid_outgoing` aggiunge anche gli invii falliti o in corso;
 * le richieste di incasso mai pagate non interessano.
 */
export function openHistory(): HistoryReader {
  const seen = new Map<string, HistoryItem>();
  let offset = 0;
  return async () => {
    // Il collegamento può essere stato rifatto tra una pagina e l'altra: si usa quello di adesso.
    const c = client;
    if (!c) throw new Error(NOT_CONNECTED);
    const chunk = (from: number) =>
      c.request('list_transactions', {limit: HISTORY_CHUNK, offset: from, unpaid_outgoing: true});
    let chunks: any[];
    try {
      chunks = await Promise.all([chunk(offset), chunk(offset + HISTORY_CHUNK)]);
    } catch (e: any) {
      if (/RESTRICTED|NOT_IMPLEMENTED/.test(e.code)) {
        throw new Error('Questo collegamento NWC non lascia leggere lo storico: va attivato il permesso nel tuo servizio.');
      }
      throw e.failure ? new Error(errorText(e)) : e;
    }
    const txs: any[] = chunks.flatMap(res => res?.transactions ?? []);
    offset += txs.length;
    for (const tx of txs) {
      const item = historyItem(tx);
      // Con un pagamento nuovo tra una pagina e l'altra l'elenco scorre: i doppioni si uniscono.
      if (item) seen.set(item.id, item);
    }
    return {items: newestFirst([...seen.values()]), more: txs.length >= HISTORY_PAGE};
  };
}

function historyItem(tx: any): HistoryItem | null {
  const incoming = tx?.type === 'incoming';
  const raw = stateOf(tx);
  if (incoming && raw !== 'settled') return null;
  const sat = Number(tx.amount ?? 0) / 1000;
  return {
    // L'hash da solo non basta: una fattura fallita e poi riprovata è lo stesso hash con due
    // esiti, e un pagamento a se stessi compare sia in uscita sia in entrata.
    id: `${incoming ? 'in' : 'out'}:${tx.payment_hash}:${tx.created_at}`,
    incoming,
    amountSat: incoming ? Math.floor(sat) : Math.ceil(sat),
    feeSat: feeOf(tx),
    description:
      cleanDescription(tx.description) || cleanDescription(tx.metadata?.comment) || invoiceDescription(tx.invoice),
    at: Number(tx.settled_at || tx.created_at || 0) * 1000,
    state: raw === 'expired' ? 'incomplete' : raw,
  };
}

const EXPIRY_S = 3600;

export async function createInvoice(amountSat: number, memo: string): Promise<CreatedInvoice> {
  const res = await ask('make_invoice', {amount: amountSat * 1000, description: memo, expiry: EXPIRY_S});
  const paymentRequest = String(res?.invoice ?? '').toLowerCase();
  // Si controlla qui: è quello che finisce nel QR mostrato a chi paga.
  const decoded = decodeBolt11(paymentRequest);
  if (decoded.amountSat !== amountSat) throw new Error('Il servizio NWC ha creato una fattura di importo diverso.');
  return {paymentRequest, rHash: decoded.paymentHash};
}

/** Chiama onSettled quando la fattura viene pagata (vedi watchInvoice in node.ts). */
export function watchInvoice(inv: CreatedInvoice, onSettled: (sat: number) => void, onExpired: () => void): () => void {
  let stopped = false;
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const c = client;

  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    c?.activity.delete(tick);
  };
  const tick = async () => {
    if (stopped || busy || !c) return;
    busy = true;
    clearTimeout(timer);
    try {
      const tx = await lookup(c, inv.rHash);
      if (stopped) return;
      if (tx?.state === 'settled') {
        stop();
        onSettled(tx.amountSat);
        return;
      }
      if (tx?.state === 'expired') {
        stop();
        onExpired();
        return;
      }
    } catch {
      // servizio momentaneamente irraggiungibile: si riprova al giro dopo
    } finally {
      busy = false;
    }
    if (!stopped) timer = setTimeout(tick, 3000);
  };
  // Il servizio avvisa quando arriva un pagamento: si controlla subito, senza aspettare il giro.
  c?.activity.add(tick);
  tick();
  return stop;
}
