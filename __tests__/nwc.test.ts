/**
 * Nostr Wallet Connect con un relay e un wallet finti, ma con firme e cifratura vere.
 * @format
 */
import {finalizeEvent, generateSecretKey, getPublicKey, verifyEvent} from 'nostr-tools/pure';
import * as nip04 from 'nostr-tools/nip04';
import * as nip44 from 'nostr-tools/nip44';
import {bytesToHex} from 'nostr-tools/utils';
import {NwcStore, parseNwc} from '../src/lnc/nwcStore';
import * as nwc from '../src/lnc/nwc';
import type {DecodedInvoice} from '../src/lnc/node';

const mockSaved: Record<string, string> = {};
jest.mock('react-native-encrypted-storage', () => ({
  getItem: async (k: string) => mockSaved[k] ?? null,
  setItem: async (k: string, v: string) => {
    mockSaved[k] = v;
  },
  removeItem: async (k: string) => {
    delete mockSaved[k];
  },
}));

const walletKey = generateSecretKey();
const walletPubkey = getPublicKey(walletKey);
const appKey = generateSecretKey();
const appPubkey = getPublicKey(appKey);
const uri = (extra = '', relay = 'wss://uno.test') =>
  `nostr+walletconnect://${walletPubkey}?relay=${relay}&secret=${bytesToHex(appKey)}${extra}`;

type Reply = {result?: any; error?: {code: string; message: string}} | null;
const NOT_FOUND: Reply = {error: {code: 'NOT_FOUND', message: 'The requested resource was not found'}};

const world = {
  /** Relay che non si aprono. */
  down: new Set<string>(),
  info: 'nip44_v2 nip04' as string | null,
  delay: 100,
  handlers: {} as Record<string, (params: any, event: any) => Reply>,
  asked: [] as {method: string; params: any; event: any; at: number}[],
  sockets: [] as FakeSocket[],
};

class FakeSocket {
  static OPEN = 1;
  readyState = 0;
  onopen: any = null;
  onmessage: any = null;
  onclose: any = null;
  subs = new Map<string, any>();
  /** Collegamento morto che sembra ancora aperto: non passa più niente. */
  dead = false;
  constructor(public url: string) {
    world.sockets.push(this);
    setTimeout(() => (world.down.has(url) ? this.end() : this.start()), 50);
  }
  start() {
    if (this.readyState !== 0) return;
    this.readyState = 1;
    this.onopen?.();
  }
  end() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.();
  }
  close() {
    this.end();
  }
  deliver(msg: unknown) {
    if (this.readyState === 1 && !this.dead) this.onmessage?.({data: JSON.stringify(msg)});
  }
  send(text: string) {
    if (this.dead) return;
    const [type, a, b] = JSON.parse(text);
    if (type === 'REQ') {
      this.subs.set(a, b);
      if (b.kinds[0] === 13194) {
        setTimeout(() => {
          if (world.info !== null) {
            const tags = world.info ? [['encryption', world.info]] : [];
            this.deliver(['EVENT', a, sign(13194, 'pay_invoice get_balance', tags)]);
          }
          this.deliver(['EOSE', a]);
        }, 20);
      }
      return;
    }
    if (type === 'EVENT') wallet(a);
  }
}
(globalThis as any).WebSocket = FakeSocket;

const sign = (kind: number, content: string, tags: string[][]) =>
  JSON.parse(JSON.stringify(finalizeEvent({kind, content, tags, created_at: Math.floor(Date.now() / 1000)}, walletKey)));

/** Il relay consegna un messaggio del wallet a chi è in ascolto. */
const publish = (event: any) =>
  world.sockets.forEach(ws =>
    ws.subs.forEach((f, id) => {
      if (f.kinds.includes(event.kind)) ws.deliver(['EVENT', id, event]);
    }),
  );

const seen = new Set<string>();
function wallet(event: any) {
  expect(verifyEvent(event)).toBe(true);
  expect(event.pubkey).toBe(appPubkey);
  if (seen.has(event.id)) return; // stessa richiesta da due relay
  seen.add(event.id);
  const modern = event.tags.some((t: string[]) => t[0] === 'encryption' && t[1] === 'nip44_v2');
  const key = nip44.getConversationKey(walletKey, appPubkey);
  const {method, params} = JSON.parse(
    modern ? nip44.decrypt(event.content, key) : nip04.decrypt(walletKey, appPubkey, event.content),
  );
  world.asked.push({method, params, event, at: Date.now()});
  const reply = world.handlers[method]?.(params, event) ?? null;
  if (!reply) return;
  const text = JSON.stringify({result_type: method, ...reply});
  setTimeout(
    () =>
      publish(
        sign(23195, modern ? nip44.encrypt(text, key) : nip04.encrypt(walletKey, appPubkey, text), [
          ['p', appPubkey],
          ['e', event.id],
        ]),
      ),
    world.delay,
  );
}

const count = (method: string) => world.asked.filter(a => a.method === method).length;
const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const settle = async <T>(p: Promise<T>, ms: number): Promise<{value?: T; error?: string}> => {
  const out: {value?: T; error?: string} = {};
  p.then(
    v => (out.value = v),
    e => (out.error = e.message),
  );
  await pass(ms);
  return out;
};

const HASH = 'ab'.repeat(32);
const inv: DecodedInvoice = {
  paymentRequest: 'lnbc1prova',
  paymentHash: HASH,
  amountSat: 1000,
  description: '',
  expiresAt: 0,
};

let store: NwcStore;
beforeEach(async () => {
  jest.useFakeTimers();
  Object.keys(mockSaved).forEach(k => delete mockSaved[k]);
  Object.assign(world, {down: new Set(), info: 'nip44_v2 nip04', delay: 100, asked: [], sockets: []});
  world.handlers = {
    get_balance: () => ({result: {balance: 1_234_999}}),
    get_info: () => ({result: {methods: [], lud16: 'mario@esempio.it'}}),
  };
  store = new NwcStore();
});
afterEach(() => {
  nwc.disconnect();
  jest.useRealTimers();
});

async function pairUp(code = uri()) {
  store.beginPairing(parseNwc(code)!);
  const out = await settle(nwc.connect(store), 1000);
  if (!out.error) await store.commit();
  world.asked.length = 0;
  return out;
}

describe('codice di collegamento', () => {
  test('quello di Alby Hub: due relay e indirizzo', () => {
    expect(parseNwc(uri('&relay=wss%3A%2F%2Fdue.test%2Fv1&lud16=Mario@Esempio.it'))).toEqual({
      walletPubkey,
      secret: bytesToHex(appKey),
      relays: ['wss://uno.test', 'wss://due.test/v1'],
      address: 'mario@esempio.it',
      encryption: null,
    });
  });
  test.each([
    ['senza "//"', uri().replace('://', ':'), true],
    ['maiuscolo, da un QR', uri().replace('nostr+walletconnect', 'NOSTR+WALLETCONNECT'), true],
    ['dentro un link', `https://getalby.com/nwc/new#${uri()}`, true],
    ['senza chiave segreta', uri().replace(/&secret=.*/, ''), false],
    ['senza relay', uri('', ''), false],
    ['relay che non è un relay', uri('', 'https://uno.test'), false],
    ['una fattura', 'lnbc1abc', false],
    ['frase di LNC', 'uno due tre quattro cinque sei sette otto nove dieci', false],
  ])('%s', (_, text, valid) => {
    expect(parseNwc(text) !== null).toBe(valid);
  });
  test('un indirizzo scritto male si ignora, il resto vale', () => {
    expect(parseNwc(uri('&lud16=<script>'))?.address).toBe('');
  });
});

describe('primo collegamento', () => {
  test.each([
    ['cifratura nuova', 'nip44_v2 nip04', 'nip44_v2'],
    ['servizio vecchio', '', 'nip04'],
  ])('%s', async (_, info, encryption) => {
    world.info = info;
    expect((await pairUp()).error).toBeUndefined();
    expect(store.connection?.encryption).toBe(encryption);
    expect((await settle(nwc.getBalanceSat(), 500)).value).toBe(1234); // da millisatoshi, per difetto
    expect(JSON.parse(mockSaved.nwc_credentials_v1).encryption).toBe(encryption);
  });

  test('senza biglietto da visita e con un servizio vecchio si ripiega sulla cifratura vecchia', async () => {
    world.info = null;
    world.handlers.get_balance = (_p, e) =>
      e.tags.some((t: string[]) => t[0] === 'encryption') ? null : {result: {balance: 1000}};
    store.beginPairing(parseNwc(uri())!);
    expect((await settle(nwc.connect(store), 20_000)).error).toBeUndefined();
    expect(store.connection?.encryption).toBe('nip04');
  });

  test('servizio spento o collegamento revocato: lo si dice, e non si salva niente', async () => {
    world.handlers = {};
    store.beginPairing(parseNwc(uri())!);
    const out = await settle(nwc.connect(store), 30_000);
    expect(out.error).toMatch(/non risponde.*revocato/);
    expect(mockSaved.nwc_credentials_v1).toBeUndefined();
  });

  test('senza il permesso di leggere il saldo si chiede un altro collegamento', async () => {
    world.handlers.get_balance = () => ({error: {code: 'RESTRICTED', message: 'no'}});
    expect((await pairUp()).error).toMatch(/saldo/);
  });

  test('relay irraggiungibile', async () => {
    world.down.add('wss://uno.test');
    expect((await pairUp()).error).toMatch(/Relay Nostr non raggiungibile/);
  });

  test('con due relay ne basta uno', async () => {
    world.down.add('wss://uno.test');
    expect((await pairUp(uri('&relay=wss://due.test'))).error).toBeUndefined();
  });
});

describe('collegamento', () => {
  test('una risposta vecchia ripresentata dal relay come nuova viene ignorata', async () => {
    await pairUp();
    // Contenuto autentico del wallet, ma riferito ("e") a un'altra richiesta: la firma non torna più.
    let stolen: any;
    const original = FakeSocket.prototype.deliver;
    const spy = jest.spyOn(FakeSocket.prototype, 'deliver').mockImplementation(function (this: FakeSocket, m: any) {
      if (m[2]?.kind === 23195) stolen = m[2];
      original.call(this, m);
    });
    expect((await settle(nwc.getBalanceSat(), 500)).value).toBe(1234);
    spy.mockRestore();

    world.handlers.get_balance = () => null;
    const second = nwc.getBalanceSat(3000).catch(e => e.message);
    await pass(10);
    expect(world.asked).toHaveLength(2);
    world.sockets.forEach(ws => ws.deliver(['EVENT', 'lampo', {...stolen, tags: [['e', world.asked[1].event.id]]}]));
    await pass(5000);
    expect(await second).toMatch(/non risponde/);
  });

  test('di ritorno dal background si riapre subito, senza aspettare la scadenza', async () => {
    await pairUp();
    world.sockets.forEach(ws => (ws.dead = true));
    nwc.dropStale();
    expect((await settle(nwc.getBalanceSat(6000), 400)).value).toBe(1234);
  });

  test('relay chiuso per inattività: la richiesta dopo lo riapre da sola', async () => {
    await pairUp();
    world.sockets.forEach(ws => ws.end());
    expect((await settle(nwc.getBalanceSat(), 400)).value).toBe(1234);
  });

  test('l’indirizzo Lightning creato dopo nel servizio si aggiorna e resta salvato', async () => {
    await pairUp();
    expect((await settle(nwc.readAddress(), 500)).value).toBe('mario@esempio.it');
    expect(JSON.parse(mockSaved.nwc_credentials_v1).address).toBe('mario@esempio.it');
    const sockets = world.sockets.length;
    await settle(nwc.connect(store), 500);
    expect(world.sockets.length).toBe(sockets); // stesso collegamento, non uno nuovo
  });
});

describe('pagamenti', () => {
  beforeEach(async () => {
    await pairUp();
  });

  test('riuscito: commissione in sat e richiesta con scadenza', async () => {
    world.handlers.pay_invoice = () => ({result: {preimage: 'x', fees_paid: 3000}});
    expect((await settle(nwc.payInvoice(inv, 1000), 500)).value).toEqual({kind: 'paid', feeSat: 3});
    const {params, event} = world.asked[0];
    expect(params).toEqual({invoice: 'lnbc1prova'}); // importo già nella fattura
    expect(Number(event.tags.find((t: string[]) => t[0] === 'expiration')[1])).toBeGreaterThan(event.created_at);
    expect(count('lookup_invoice')).toBe(0);
  });

  test('importo libero: si manda in millisatoshi; senza commissione dichiarata non se ne inventa una', async () => {
    world.handlers.pay_invoice = () => ({result: {preimage: 'x'}});
    const out = await settle(nwc.payInvoice({...inv, amountSat: 0}, 21), 500);
    expect(world.asked[0].params.amount).toBe(21_000);
    expect(out.value).toEqual({kind: 'paid', feeSat: null});
  });

  test.each([
    ['INSUFFICIENT_BALANCE', 'x', /Saldo insufficiente/],
    ['QUOTA_EXCEEDED', 'x', /limite di spesa/],
    ['INTERNAL', 'FAILURE_REASON_NO_ROUTE', /Nessun percorso/],
    ['INTERNAL', 'this invoice has already been paid', /già stata pagata/],
    ['INTERNAL', 'this payment failed recently, please try again in a few seconds', /qualche secondo/],
  ])('rifiutato (%s %s)', async (code, message, expected) => {
    world.handlers.pay_invoice = () => ({error: {code, message}});
    expect((await settle(nwc.payInvoice(inv, 1000), 500)).error).toMatch(expected);
    expect(count('pay_invoice')).toBe(1);
  });

  test('fattura scaduta: il servizio non ha mai provato, si dice subito', async () => {
    world.handlers.pay_invoice = () => ({error: {code: 'INTERNAL', message: 'this invoice has expired'}});
    world.handlers.lookup_invoice = () => NOT_FOUND;
    expect((await settle(nwc.payInvoice(inv, 1000), 1000)).error).toMatch(/scaduta/);
  });

  test('la risposta si perde ma il pagamento è riuscito: risulta pagato', async () => {
    world.handlers.pay_invoice = () => null;
    world.handlers.lookup_invoice = () => ({result: {type: 'outgoing', state: 'settled', fees_paid: 1000}});
    const p = settle(nwc.payInvoice(inv, 1000), 6000);
    await pass(200);
    world.sockets.forEach(ws => ws.end());
    const out = await p;
    // Il collegamento cade mentre si aspetta: ci si accorge al controllo dopo, non più tardi.
    expect(out).toEqual({});
    await pass(12_000);
    expect(out.value).toEqual({kind: 'paid', feeSat: 1});
    expect(count('pay_invoice')).toBe(1);
  });

  test('ancora in corso oltre il tempo: esito ignoto, mai "fallito"', async () => {
    world.handlers.pay_invoice = () => null;
    world.handlers.lookup_invoice = () => ({result: {type: 'outgoing', state: 'pending'}});
    const out = await settle(nwc.payInvoice(inv, 1000), 80_000);
    expect(out).toEqual({});
    await pass(60_000);
    expect(out.value).toEqual({kind: 'unknown'});
  });

  test('servizio muto fino alla fine: esito ignoto', async () => {
    world.handlers.pay_invoice = () => null;
    expect((await settle(nwc.payInvoice(inv, 1000), 300_000)).value).toEqual({kind: 'unknown'});
  });

  test('mai arrivato: "non è partito" solo quando la richiesta è ormai scaduta', async () => {
    world.handlers.pay_invoice = () => null;
    world.handlers.lookup_invoice = () => NOT_FOUND;
    const out = await settle(nwc.payInvoice(inv, 1000), 70_000);
    expect(out).toEqual({});
    await pass(40_000);
    expect(out.error).toMatch(/non è partito/);
  });

  test('il servizio perde il nodo mentre paga: non si dice "fallito" anche se lui lo segna così', async () => {
    world.handlers.pay_invoice = () => ({
      error: {code: 'INTERNAL', message: 'rpc error: code = Unavailable desc = error reading from server: EOF'},
    });
    world.handlers.lookup_invoice = () => ({result: {type: 'outgoing', state: 'failed'}});
    expect((await settle(nwc.payInvoice(inv, 1000), 5000)).value).toEqual({kind: 'unknown'});
  });

  test('stessa fattura già in pagamento: si segue quella fino all’esito', async () => {
    let state = 'pending';
    world.handlers.pay_invoice = () => ({
      error: {code: 'INTERNAL', message: 'there is already a payment pending for this invoice'},
    });
    world.handlers.lookup_invoice = () => ({result: {type: 'outgoing', state, fees_paid: 0}});
    const out = await settle(nwc.payInvoice(inv, 1000), 10_000);
    expect(out).toEqual({});
    state = 'settled';
    await pass(5000);
    expect(out.value).toEqual({kind: 'paid', feeSat: 0});
  });

  test('senza rete dopo un errore dubbio non si martella il relay', async () => {
    world.handlers.pay_invoice = () => ({error: {code: 'OTHER', message: 'boh'}});
    const p = settle(nwc.payInvoice(inv, 1000), 60_000);
    await pass(60);
    world.down.add('wss://uno.test');
    await pass(100);
    world.sockets.forEach(ws => ws.end());
    await p;
    expect(world.sockets.length).toBeLessThan(50);
  });

  test('fattura dello stesso portafoglio non ancora incassata: non conta come esito', async () => {
    world.handlers.pay_invoice = () => null;
    world.handlers.lookup_invoice = () => ({result: {type: 'incoming', state: 'settled'}});
    expect((await settle(nwc.payInvoice(inv, 1000), 300_000)).value).toEqual({kind: 'unknown'});
  });

  test('"Controlla di nuovo" dice com’è finita', async () => {
    const check = async (reply: Reply) => {
      world.handlers.lookup_invoice = () => reply;
      return (await settle(nwc.checkPayment(inv), 9000)) as any;
    };
    expect((await check({result: {type: 'outgoing', state: 'settled', fees_paid: 2000}})).value).toEqual({
      kind: 'paid',
      feeSat: 2,
    });
    expect((await check({result: {type: 'outgoing', state: 'failed'}})).value.kind).toBe('failed');
    expect((await check(NOT_FOUND)).value.kind).toBe('failed');
    expect((await check({result: {type: 'outgoing', state: 'pending'}})).value.kind).toBe('unknown');
    expect((await check(null)).error).toMatch(/non risponde/);
  });
});

describe('ricevere', () => {
  // Esempio ufficiale della specifica: 250.000 sat.
  const COFFEE =
    'lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpu9qrsgquk0rl77nj30yxdy8j9vdx85fkpmdla2087ne0xh8nhedh8w27kyke0lp53ut353s06fv3qfegext0eh0ymjpf39tuven09sam30g4vgpfna3rh';

  beforeEach(async () => {
    await pairUp();
    world.handlers.make_invoice = () => ({result: {invoice: COFFEE}});
  });

  test('appena il servizio avvisa, il pagamento si vede senza aspettare il controllo', async () => {
    let state = 'pending';
    world.handlers.lookup_invoice = () => ({result: {type: 'incoming', state, amount: 250_000_000}});
    const activity = jest.fn();
    nwc.onActivity(activity);
    const created = (await settle(nwc.createInvoice(250_000, 'caffè'), 500)).value!;
    expect(world.asked[0].params).toEqual({amount: 250_000_000, description: 'caffè', expiry: 3600});
    expect(created.paymentRequest).toBe(COFFEE);

    const settled = jest.fn();
    nwc.watchInvoice(created, settled, jest.fn());
    await pass(500);
    expect(settled).not.toHaveBeenCalled();
    state = 'settled';
    publish(sign(23197, 'cifrato', [['p', appPubkey]]));
    await pass(300);
    expect(settled).toHaveBeenCalledWith(250_000);
    expect(activity).toHaveBeenCalledTimes(1);
    const before = count('lookup_invoice');
    await pass(20_000);
    expect(count('lookup_invoice')).toBe(before); // finito: non si controlla più
  });

  test('scaduta', async () => {
    world.handlers.lookup_invoice = () => ({result: {type: 'incoming', state: 'expired'}});
    const expired = jest.fn();
    nwc.watchInvoice({paymentRequest: COFFEE, rHash: HASH}, jest.fn(), expired);
    await pass(5000);
    expect(expired).toHaveBeenCalledTimes(1);
  });

  test('una fattura di importo diverso da quello chiesto non si mostra', async () => {
    expect((await settle(nwc.createInvoice(500, ''), 500)).error).toMatch(/importo diverso/);
  });
});

test('scollegando, chi aspettava una risposta si ferma', async () => {
  await pairUp();
  world.handlers.get_balance = () => null;
  const p = settle(nwc.getBalanceSat(), 1000);
  nwc.disconnect();
  expect((await p).error).toMatch(/non collegato/);
  await expect(nwc.getBalanceSat()).rejects.toThrow(/non collegato/);
});

describe('storico', () => {
  const tx = (n: number, extra = {}) => ({
    type: 'outgoing',
    state: 'settled',
    payment_hash: `h${n}`,
    description: `n. ${n}`,
    amount: 1_500_000,
    fees_paid: 10_000,
    created_at: 1000 + n,
    settled_at: 1000 + n,
    ...extra,
  });
  const serve = (all: any[]) => {
    world.handlers.list_transactions = ({limit, offset}) => ({
      result: {transactions: all.slice(offset, offset + limit), total_count: all.length},
    });
  };

  test('riusciti, falliti e in corso; mai le richieste non pagate', async () => {
    await pairUp();
    serve([
      tx(5, {type: 'incoming', amount: 2_100_999, fees_paid: 0}),
      tx(4, {state: 'failed', settled_at: null}),
      tx(3, {state: 'pending', settled_at: null, description: '[["text/plain","zap"]]'}),
      tx(2, {state: 'expired', settled_at: null}),
      tx(1, {type: 'incoming', state: 'expired', settled_at: null}),
      tx(0, {state: undefined, amount: 1_500_001}), // servizio vecchio, senza "state"
    ]);
    const {value} = await settle(nwc.openHistory()(), 1000);
    expect(world.asked.map(a => a.params)).toEqual([
      {limit: 10, offset: 0, unpaid_outgoing: true},
      {limit: 10, offset: 10, unpaid_outgoing: true},
    ]);
    expect(value!.more).toBe(false);
    expect(value!.items.map(i => [i.incoming, i.amountSat, i.state, i.description])).toEqual([
      [true, 2100, 'settled', 'n. 5'],
      [false, 1500, 'failed', 'n. 4'],
      [false, 1500, 'pending', ''],
      [false, 1500, 'incomplete', 'n. 2'],
      [false, 1501, 'settled', 'n. 0'],
    ]);
    expect(value!.items[4]).toMatchObject({feeSat: 10, at: 1_000_000});
  });

  test('fattura fallita e poi riprovata: si vedono tutti e due i tentativi, ognuno col suo esito', async () => {
    await pairUp();
    serve([tx(9, {payment_hash: 'x'}), tx(8, {payment_hash: 'x', state: 'failed', settled_at: null})]);
    const {value} = await settle(nwc.openHistory()(), 1000);
    expect(value!.items.map(i => i.state)).toEqual(['settled', 'failed']);
  });

  test('una pagina per volta; un pagamento nuovo nel frattempo non crea doppioni', async () => {
    await pairUp();
    const all = Array.from({length: 45}, (_, i) => tx(45 - i));
    serve(all);
    const read = nwc.openHistory();
    expect((await settle(read(), 1000)).value).toMatchObject({more: true, items: {length: 20}});
    all.unshift(tx(46));
    await settle(read(), 1000);
    const {value} = await settle(read(), 1000);
    expect(value!.more).toBe(false);
    const ids = value!.items.map(i => i.id);
    expect(ids).toHaveLength(45);
    expect(new Set(ids).size).toBe(45);
  });

  test('senza il permesso lo dice in modo chiaro', async () => {
    await pairUp();
    world.handlers.list_transactions = () => ({error: {code: 'RESTRICTED', message: 'no'}});
    expect((await settle(nwc.openHistory()(), 1000)).error).toMatch('non lascia leggere lo storico');
  });

  test('servizio muto o non collegato: un errore, non un\'attesa infinita', async () => {
    expect((await settle(nwc.openHistory()(), 10)).error).toMatch('non collegato');
    await pairUp();
    world.handlers.list_transactions = () => null;
    expect((await settle(nwc.openHistory()(), 60_000)).error).toBeTruthy();
  });
});
